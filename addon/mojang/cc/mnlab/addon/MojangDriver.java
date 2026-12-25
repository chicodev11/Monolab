package cc.mnlab.addon;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import net.minecraft.core.Holder;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.ai.attributes.Attribute;
import net.minecraft.world.entity.ai.attributes.AttributeInstance;
import net.minecraft.world.entity.ai.attributes.Attributes;
import net.minecraft.world.entity.projectile.ProjectileUtil;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

final class MojangDriver {
    private static final long LIMIT_MS = 5 * 60_000;
    private static final long SILENT_MS = 2_000;
    private static final long TWICE_MS = 800;
    private static final long LET_GO_MS = 60_000;
    private static final long TOLD_MS = 5_000;
    private static final double HIT_REACH = 3;
    private static final double USE_REACH = 4.5;
    private static final int MOST_ACTS = 4;
    private static final int MOST_WORDS = 256;
    private static final List<Holder<Attribute>> LEGS = List.of(Attributes.MOVEMENT_SPEED, Attributes.JUMP_STRENGTH);

    private static final class Drive {
        private final long started = System.currentTimeMillis();
        private final Queue<Boolean> hits = new ConcurrentLinkedQueue<>();
        private final DriveOrder.Stride stride = new DriveOrder.Stride();
        private long heard = started;
        private DriveOrder order;
        private String over;
        private ServerPlayer player;
        private ServerBossEvent bar;
        private boolean low;
        private long sneaked;
    }

    private record Ended(String why, long at) {}

    private final MinecraftServer server;
    private final Queue<String> words = new ConcurrentLinkedQueue<>();
    private final Map<UUID, Drive> drives = new ConcurrentHashMap<>();
    private final Map<UUID, Ended> ended = new HashMap<>();
    private final Map<UUID, Long> escapes = new HashMap<>();

    MojangDriver(MinecraftServer server) {
        this.server = server;
    }

    void hear(String text) {
        if (words.size() < MOST_WORDS) {
            words.add(text);
        }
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
            case "go" -> {
                if (parts.length == 7) {
                    try {
                        drive.order = DriveOrder.of(parts);
                        drive.heard = System.currentTimeMillis();
                    } catch (NumberFormatException broken) {
                        return;
                    }
                }
            }
            case "hit", "use" -> {
                if (drive.hits.size() < MOST_ACTS) {
                    drive.hits.add(parts[0].equals("hit"));
                }
            }
            default -> {}
        }
    }

    private void start(UUID uuid) {
        ServerPlayer player = server.getPlayerList().getPlayer(uuid);
        if (player == null || drives.containsKey(uuid)) {
            return;
        }
        Long escape = escapes.get(uuid);
        if (escape != null && System.currentTimeMillis() - escape < LET_GO_MS) {
            ended.put(uuid, new Ended("resting", System.currentTimeMillis()));
            return;
        }
        escapes.remove(uuid);
        ended.remove(uuid);
        Drive drive = new Drive();
        drive.player = player;
        drive.low = player.isShiftKeyDown();
        drives.put(uuid, drive);
    }

    void tell(UUID uuid, Json out) {
        Drive drive = drives.get(uuid);
        if (drive != null) {
            out.put("driven", Math.max(0, (LIMIT_MS - (System.currentTimeMillis() - drive.started)) / 1000));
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
        if (server.getPlayerList().getPlayer(player.getUUID()) != player) {
            return server.getPlayerList().getPlayer(player.getUUID()) == null ? "left" : "busy";
        }
        boolean low = player.isShiftKeyDown();
        if (low && !drive.low) {
            if (now - drive.sneaked <= TWICE_MS) {
                return "escaped";
            }
            drive.sneaked = now;
        }
        drive.low = low;
        if (drive.over != null) {
            return drive.over;
        }
        if (now - drive.heard > SILENT_MS) {
            return "lost";
        }
        if (now - drive.started > LIMIT_MS) {
            return "time";
        }
        return player.isDeadOrDying() || player.isPassenger() || player.isSleeping() || player.isFallFlying() || player.isSpectator() ? "busy" : null;
    }

    private void move(Drive drive) {
        ServerPlayer player = drive.player;
        if (drive.bar == null) {
            hold(drive);
        }
        drive.bar.setProgress(Math.max(0f, 1f - (System.currentTimeMillis() - drive.started) / (float) LIMIT_MS));
        DriveOrder order = drive.order;
        if (order == null) {
            return;
        }
        float away = Math.abs(((player.getYRot() - order.yaw()) % 360 + 540) % 360 - 180);
        if (away >= 0.5f || Math.abs(player.getXRot() - order.pitch()) >= 0.5f) {
            Bridge.turn(player, order.yaw(), order.pitch());
        }
        boolean floating = player.isInWater() || player.isInLava();
        double up = drive.stride.up(order, player.getAbilities().flying, floating, player.onClimbable(), player.onGround());
        if (drive.stride.pushes(order)) {
            double[] push = order.push(floating ? DriveOrder.WALK / 2 : DriveOrder.WALK);
            player.setDeltaMovement(push[0], up, push[1]);
            Bridge.push(player);
        }
        for (Boolean hit = drive.hits.poll(); hit != null; hit = drive.hits.poll()) {
            if (hit) {
                hit(player, order);
            } else {
                use(player, order);
            }
        }
    }

    private static void hold(Drive drive) {
        ServerPlayer player = drive.player;
        drive.bar = Bridge.bar(Component.literal(MojangReports.korean(player)
                ? "서버 관리자가 조종하고 있어요. 웅크리기를 두 번 누르면 풀려요."
                : "The server owner is controlling you. Sneak twice to break free."));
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
        ended.put(uuid, new Ended(why, System.currentTimeMillis()));
        if (why.equals("escaped")) {
            escapes.put(uuid, System.currentTimeMillis());
        }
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

    private static BlockHitResult look(ServerPlayer player, ServerLevel level, Vec3 eye, Vec3 end) {
        return level.clip(new ClipContext(eye, end, ClipContext.Block.OUTLINE, ClipContext.Fluid.NONE, player));
    }

    private static Vec3 end(Vec3 eye, DriveOrder order, double reach) {
        double[] ahead = order.ahead();
        return eye.add(ahead[0] * reach, ahead[1] * reach, ahead[2] * reach);
    }

    private static void hit(ServerPlayer player, DriveOrder order) {
        ServerLevel level = Bridge.levelOf(player);
        Vec3 eye = player.getEyePosition();
        Vec3 end = end(eye, order, HIT_REACH);
        BlockHitResult wall = look(player, level, eye, end);
        if (wall.getType() != HitResult.Type.MISS) {
            end = wall.getLocation();
        }
        Bridge.wave(player);
        EntityHitResult found = ProjectileUtil.getEntityHitResult(level, player, eye, end, player.getBoundingBox().inflate(HIT_REACH + 1),
                one -> one != player && !one.isSpectator() && one.isPickable(), 0.1f);
        if (found != null) {
            player.attack(found.getEntity());
        }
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
