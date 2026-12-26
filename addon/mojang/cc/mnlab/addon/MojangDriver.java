package cc.mnlab.addon;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ScheduledExecutorService;
import net.minecraft.core.Holder;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.game.ServerboundClientCommandPacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.ai.attributes.Attribute;
import net.minecraft.world.entity.ai.attributes.AttributeInstance;
import net.minecraft.world.entity.ai.attributes.AttributeModifier;
import net.minecraft.world.entity.ai.attributes.Attributes;
import net.minecraft.world.entity.projectile.ProjectileUtil;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

final class MojangDriver {
    private static final long SILENT_MS = 2_000;
    private static final long TOLD_MS = 5_000;
    private static final double HIT_REACH = 3;
    static final double USE_REACH = 4.5;
    private static final int MOST_ACTS = 4;
    private static final int MOST_WORDS = 256;
    private static final List<Holder<Attribute>> LEGS = List.of(Attributes.MOVEMENT_SPEED, Attributes.JUMP_STRENGTH);

    private static final class Drive {
        private final long started = System.currentTimeMillis();
        private final Queue<Boolean> hits = new ConcurrentLinkedQueue<>();
        private final DriveStride stride = new DriveStride();
        private volatile long heard = started;
        private volatile DriveOrder order;
        private DrivePace pace;
        private volatile boolean smooth;
        private volatile boolean idle;
        private boolean leapt;
        private String over;
        private volatile ServerPlayer player;
        private ServerBossEvent bar;
        private volatile boolean shut;
        private final DriveHands hands = new DriveHands();
    }

    private record Ended(String why, long at) {}

    private final MinecraftServer server;
    private final Queue<String> words = new ConcurrentLinkedQueue<>();
    private final Map<UUID, Drive> drives = new ConcurrentHashMap<>();
    private final Map<UUID, Ended> ended = new HashMap<>();
    private ScheduledExecutorService clock;

    MojangDriver(MinecraftServer server) {
        this.server = server;
    }

    void hear(String text) {
        if (text.startsWith("go ") && steer(text.trim().split(" "))) {
            return;
        }
        if (words.size() < MOST_WORDS) {
            words.add(text);
        }
    }

    private boolean steer(String[] parts) {
        UUID uuid = parts.length == 7 ? WatchLine.who(parts[1]) : null;
        Drive drive = uuid == null ? null : drives.get(uuid);
        if (drive == null) {
            return false;
        }
        try {
            drive.order = DriveOrder.of(parts);
            drive.heard = System.currentTimeMillis();
        } catch (NumberFormatException broken) {
            return true;
        }
        return true;
    }

    boolean holds(ServerPlayer player) {
        return !drives.isEmpty() && drives.containsKey(player.getUUID());
    }

    private void obey(String text) {
        String[] parts = text.trim().split(" ");
        UUID uuid = parts.length < 2 ? null : WatchLine.who(parts[1]);
        if (uuid == null) {
            return;
        }
        Drive drive = drives.get(uuid);
        if (parts[0].equals("start")) {
            start(uuid);
            return;
        }
        if (drive == null) {
            return;
        }
        switch (parts[0]) {
            case "stop" -> drive.over = "stopped";
            case "close" -> drive.shut = true;
            case "go" -> steer(parts);
            case "hit", "use" -> {
                if (drive.hits.size() < MOST_ACTS) {
                    drive.hits.add(parts[0].equals("hit"));
                }
            }
            default -> drive.hands.hear(parts);
        }
    }

    boolean packs(UUID uuid) {
        Drive drive = drives.get(uuid);
        return drive != null && drive.hands.pack();
    }

    private void start(UUID uuid) {
        ServerPlayer player = server.getPlayerList().getPlayer(uuid);
        if (player == null) {
            return;
        }
        Drive held = drives.get(uuid);
        if (held != null) {
            held.over = null;
            held.heard = System.currentTimeMillis();
            return;
        }
        ended.remove(uuid);
        Drive drive = new Drive();
        drive.player = player;
        drive.pace = new DrivePace(player.getYRot(), player.getXRot(), drive.started);
        drive.smooth = true;
        drives.put(uuid, drive);
        if (clock == null) {
            clock = DrivePace.clock();
        }
        DrivePace.run(clock, now -> glide(drive, now));
    }

    private boolean glide(Drive drive, long now) {
        ServerPlayer player = drive.player;
        if (drives.get(player.getUUID()) != drive) {
            return false;
        }
        DriveOrder order = drive.order;
        if (order == null || drive.idle) {
            return true;
        }
        float[] look = drive.smooth ? drive.pace.look(order, now) : null;
        if (look != null && !Bridge.look(player, look[0], look[1])) {
            drive.smooth = false;
        }
        double[] shove = drive.pace.shove(order, now);
        if (shove != null) {
            Bridge.shove(player, new Vec3(shove[0], shove[1], shove[2]));
        }
        return true;
    }

    void tell(UUID uuid, Json out) {
        Drive drive = drives.get(uuid);
        if (drive != null) {
            out.put("driven", (System.currentTimeMillis() - drive.started) / 1000).put("hands", true);
            return;
        }
        Ended last = ended.get(uuid);
        if (last != null && System.currentTimeMillis() - last.at() < TOLD_MS) {
            out.put("driveEnd", last.why());
        }
    }

    void stop() {
        List.copyOf(drives.values()).forEach(one -> release(one, "stopped"));
        words.clear();
        if (clock != null) {
            clock.shutdownNow();
            clock = null;
        }
    }

    void tick() {
        for (String one = words.poll(); one != null; one = words.poll()) {
            obey(one);
        }
        for (Drive drive : List.copyOf(drives.values())) {
            String over = over(drive);
            if (over != null) {
                release(drive, over);
            } else {
                move(drive);
            }
        }
    }

    private String over(Drive drive) {
        ServerPlayer player = drive.player;
        long now = System.currentTimeMillis();
        ServerPlayer current = server.getPlayerList().getPlayer(player.getUUID());
        if (current == null) {
            return "left";
        }
        if (current != player) {
            if (drive.bar != null) {
                drive.bar.removePlayer(player);
                drive.bar = null;
            }
            drive.player = current;
        }
        if (drive.over != null) {
            return drive.over;
        }
        if (now - drive.heard > SILENT_MS) {
            return "lost";
        }
        return null;
    }

    private void move(Drive drive) {
        ServerPlayer player = drive.player;
        if (drive.bar == null) {
            hold(drive);
        }
        drive.idle = player.isDeadOrDying() || player.isSleeping() || player.isPassenger();
        if (drive.shut) {
            drive.shut = false;
            drive.hands.shut();
            player.closeContainer();
        }
        DriveOrder order = drive.order;
        if (order == null) {
            return;
        }
        if (order.jump() && !drive.leapt && drive.idle) {
            free(player);
        }
        drive.leapt = order.jump();
        if (player.isDeadOrDying()) {
            drive.hits.clear();
            drive.hands.rest();
            return;
        }
        if (!drive.idle) {
            steer(player, drive, order);
        }
        for (Boolean hit = drive.hits.poll(); hit != null; hit = drive.hits.poll()) {
            if (hit) {
                hit(player, order);
            } else {
                use(player, order);
            }
        }
        try {
            drive.hands.work(new MojangHands(player, order), drive.idle);
        } catch (ReflectiveOperationException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static void free(ServerPlayer player) {
        if (player.isDeadOrDying()) {
            player.connection.handleClientCommand(new ServerboundClientCommandPacket(ServerboundClientCommandPacket.Action.PERFORM_RESPAWN));
        } else if (player.isSleeping()) {
            player.stopSleepInBed(true, true);
        } else {
            player.stopRiding();
        }
    }

    private static void steer(ServerPlayer player, Drive drive, DriveOrder order) {
        if (!drive.smooth && (Math.abs(DrivePace.apart(player.getYRot(), order.yaw())) >= 0.5f || Math.abs(player.getXRot() - order.pitch()) >= 0.5f)) {
            Bridge.turn(player, order.yaw(), order.pitch());
        }
        if (player.isFallFlying()) {
            drive.pace.rest();
            return;
        }
        AttributeInstance speed = player.getAttribute(Attributes.MOVEMENT_SPEED);
        drive.pace.force(
                drive.stride.step(order, drive.hands.sneaks(), drive.hands.sprints(), new DriveStride.Body(
                        player.onGround(),
                        player.getAbilities().flying,
                        player.isInWater() || player.isInLava(),
                        player.onClimbable(),
                        speed == null ? DriveStride.PLAIN_SPEED : speed(speed),
                        Bridge.levelOf(player).getBlockState(player.getBlockPosBelowThatAffectsMyMovement()).getBlock().getFriction(),
                        player.getJumpBoostPower(),
                        player.getY())),
                System.currentTimeMillis());
    }

    private static double speed(AttributeInstance held) {
        double plain = held.getBaseValue();
        double shares = 1;
        double times = 1;
        for (AttributeModifier one : held.getModifiers()) {
            String id = String.valueOf(one.id());
            if (one.amount() == -1 && id.startsWith("monolab:") || id.equals("minecraft:sprinting")) {
                continue;
            }
            switch (one.operation()) {
                case ADD_VALUE -> plain += one.amount();
                case ADD_MULTIPLIED_BASE -> shares += one.amount();
                case ADD_MULTIPLIED_TOTAL -> times *= 1 + one.amount();
            }
        }
        return Math.max(0, plain * shares * times);
    }

    private static void hold(Drive drive) {
        ServerPlayer player = drive.player;
        drive.bar = Bridge.bar(Component.literal("The server owner is controlling you."));
        drive.bar.addPlayer(player);
        for (Holder<Attribute> one : LEGS) {
            AttributeInstance value = player.getAttribute(one);
            if (value != null) {
                Bridge.hold(value);
            }
        }
    }

    private void release(Drive drive, String why) {
        UUID uuid = drive.player.getUUID();
        drives.remove(uuid);
        if (drive.order != null) {
            drive.hands.end(new MojangHands(drive.player, drive.order));
        }
        ended.put(uuid, new Ended(why, System.currentTimeMillis()));
        if (drive.bar != null) {
            drive.bar.removePlayer(drive.player);
        }
        for (Holder<Attribute> one : LEGS) {
            AttributeInstance value = drive.player.getAttribute(one);
            if (value != null) {
                Bridge.free(value);
            }
        }
    }

    static BlockHitResult look(ServerPlayer player, ServerLevel level, Vec3 eye, Vec3 end) {
        return level.clip(new ClipContext(eye, end, ClipContext.Block.OUTLINE, ClipContext.Fluid.NONE, player));
    }

    static Vec3 end(Vec3 eye, DriveOrder order, double reach) {
        double[] ahead = order.ahead();
        return eye.add(ahead[0] * reach, ahead[1] * reach, ahead[2] * reach);
    }

    static Entity facing(ServerPlayer player, DriveOrder order) {
        ServerLevel level = Bridge.levelOf(player);
        Vec3 eye = player.getEyePosition();
        Vec3 end = end(eye, order, HIT_REACH);
        BlockHitResult wall = look(player, level, eye, end);
        if (wall.getType() != HitResult.Type.MISS) {
            end = wall.getLocation();
        }
        EntityHitResult found = ProjectileUtil.getEntityHitResult(level, player, eye, end, player.getBoundingBox().inflate(HIT_REACH + 1),
                one -> one != player && !one.isSpectator() && one.isPickable(), 0.1f);
        return found == null ? null : found.getEntity();
    }

    static boolean hit(ServerPlayer player, DriveOrder order) {
        Bridge.wave(player);
        Entity found = facing(player, order);
        if (found != null) {
            player.attack(found);
        }
        return found != null;
    }

    private static void use(ServerPlayer player, DriveOrder order) {
        ServerLevel level = Bridge.levelOf(player);
        Vec3 eye = player.getEyePosition();
        BlockHitResult found = look(player, level, eye, end(eye, order, USE_REACH));
        if (found.getType() == HitResult.Type.BLOCK) {
            player.gameMode.useItemOn(player, level, player.getMainHandItem(), InteractionHand.MAIN_HAND, found);
            Bridge.wave(player);
        }
    }
}
