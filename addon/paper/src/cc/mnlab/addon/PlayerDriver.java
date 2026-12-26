package cc.mnlab.addon;

import io.papermc.paper.entity.TeleportFlag;
import io.papermc.paper.threadedregions.scheduler.ScheduledTask;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.function.BiConsumer;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.FluidCollisionMode;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemHeldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.inventory.EquipmentSlotGroup;
import org.bukkit.plugin.Plugin;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.RayTraceResult;
import org.bukkit.util.Vector;

final class PlayerDriver implements Listener {
    private static final long SILENT_MS = 2_000;
    private static final long TOLD_MS = 5_000;
    private static final double HIT_REACH = 3;
    private static final double USE_REACH = 4.5;
    private static final int MOST_ACTS = 4;

    private enum Act { HIT, USE }

    private static final class Drive {
        private final long started = System.currentTimeMillis();
        private final Queue<Act> acts = new ConcurrentLinkedQueue<>();
        private volatile long heard = started;
        private final DriveStride stride = new DriveStride();
        private volatile DriveOrder order;
        private volatile String over;
        private ScheduledTask task;
        private BossBar bar;
        private boolean acting;
        private DrivePace pace;
        private DrivePackets packets;
        private volatile boolean idle;
        private boolean leapt;
        private boolean dead;
        private volatile boolean shut;
        private final DriveHands hands = new DriveHands();
    }

    private record Ended(String why, long at) {}

    private final Plugin plugin;
    private final NamespacedKey key;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Map<UUID, Drive> drives = new ConcurrentHashMap<>();
    private final Map<UUID, Ended> ended = new ConcurrentHashMap<>();
    private ScheduledExecutorService clock;
    private volatile boolean warned;

    PlayerDriver(Plugin plugin, BiConsumer<String, Throwable> onTrouble) {
        this.plugin = plugin;
        this.key = new NamespacedKey(plugin, "driven");
        this.onTrouble = onTrouble;
    }

    void hear(String text) {
        String[] parts = text.trim().split(" ");
        UUID uuid = parts.length < 2 ? null : WatchLine.who(parts[1]);
        if (uuid == null) {
            return;
        }
        Drive drive = drives.get(uuid);
        switch (parts[0]) {
            case "start" -> start(uuid);
            case "stop" -> {
                if (drive != null) {
                    drive.over = "stopped";
                }
            }
            case "go" -> {
                if (drive != null && parts.length == 7) {
                    try {
                        drive.order = DriveOrder.of(parts);
                        drive.heard = System.currentTimeMillis();
                    } catch (NumberFormatException broken) {
                        return;
                    }
                }
            }
            case "close" -> {
                if (drive != null) {
                    drive.shut = true;
                }
            }
            case "hit" -> act(drive, Act.HIT);
            case "use" -> act(drive, Act.USE);
            default -> {
                if (drive != null) {
                    drive.hands.hear(parts);
                }
            }
        }
    }

    boolean packs(UUID uuid) {
        Drive drive = drives.get(uuid);
        return drive != null && drive.hands.pack();
    }

    private static void act(Drive drive, Act act) {
        if (drive != null && drive.acts.size() < MOST_ACTS) {
            drive.acts.add(act);
        }
    }

    private void start(UUID uuid) {
        Player player = Bukkit.getPlayer(uuid);
        if (player == null) {
            return;
        }
        Drive drive = new Drive();
        Drive held = drives.putIfAbsent(uuid, drive);
        if (held != null) {
            held.over = null;
            held.heard = System.currentTimeMillis();
            return;
        }
        ended.remove(uuid);
        drive.task = player.getScheduler().runAtFixedRate(plugin, task -> tick(player, drive, task), () -> drives.remove(uuid, drive), 1L, 1L);
        if (drive.task == null) {
            drives.remove(uuid, drive);
        }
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
        for (Map.Entry<UUID, Drive> one : drives.entrySet()) {
            Player player = Bukkit.getPlayer(one.getKey());
            if (player != null) {
                release(player, one.getValue(), "stopped");
            }
        }
        synchronized (this) {
            if (clock != null) {
                clock.shutdownNow();
                clock = null;
            }
        }
    }

    private void tick(Player player, Drive drive, ScheduledTask task) {
        long now = System.currentTimeMillis();
        String over = drive.over;
        if (over == null) {
            if (now - drive.heard > SILENT_MS) {
                over = "lost";
            }
        }
        if (over != null) {
            task.cancel();
            release(player, drive, over);
            return;
        }
        if (drive.bar == null) {
            hold(player, drive);
        }
        drive.idle = player.isDead() || player.isSleeping() || player.isInsideVehicle();
        if (drive.dead && !player.isDead()) {
            player.hideBossBar(drive.bar);
            hold(player, drive);
        }
        drive.dead = player.isDead();
        if (drive.pace == null) {
            smooth(player, drive);
        }
        if (drive.shut) {
            drive.shut = false;
            drive.hands.shut();
            player.closeInventory();
        }
        DriveOrder order = drive.order;
        if (order == null) {
            return;
        }
        if (order.jump() && !drive.leapt && drive.idle) {
            free(player);
        }
        drive.leapt = order.jump();
        if (player.isDead()) {
            drive.acts.clear();
            drive.hands.rest();
            return;
        }
        if (!drive.idle) {
            if (drive.packets == null || !drive.packets.turns()) {
                turn(player, order);
            }
            if (player.isGliding()) {
                drive.pace.rest();
            } else {
                push(player, drive, order);
            }
        }
        for (Act act = drive.acts.poll(); act != null; act = drive.acts.poll()) {
            drive.acting = true;
            try {
                if (act == Act.HIT) {
                    hit(player, order);
                } else {
                    use(player, order);
                }
            } catch (ReflectiveOperationException | RuntimeException unknown) {
                if (!warned) {
                    warned = true;
                    onTrouble.accept("Using blocks while controlling a player doesn't work on this server version.", unknown);
                }
            } finally {
                drive.acting = false;
            }
        }
        drive.acting = true;
        try {
            drive.hands.work(new PaperHands(player, order), drive.idle);
        } catch (ReflectiveOperationException | RuntimeException unknown) {
            if (!warned) {
                warned = true;
                onTrouble.accept("Using blocks while controlling a player doesn't work on this server version.", unknown);
            }
        } finally {
            drive.acting = false;
        }
    }

    private static void free(Player player) {
        if (player.isDead()) {
            player.spigot().respawn();
        } else if (player.isSleeping()) {
            player.wakeup(true);
        } else {
            player.leaveVehicle();
        }
    }

    private void smooth(Player player, Drive drive) {
        Location at = player.getLocation();
        drive.pace = new DrivePace(at.getYaw(), at.getPitch(), System.currentTimeMillis());
        drive.packets = DrivePackets.of(player);
        if (drive.packets == null) {
            if (!warned) {
                warned = true;
                onTrouble.accept("Moving a player doesn't work on this server version.", new IllegalStateException("packets"));
            }
            return;
        }
        UUID uuid = player.getUniqueId();
        synchronized (this) {
            if (clock == null) {
                clock = DrivePace.clock();
            }
            DrivePace.run(clock, now -> glide(uuid, drive, now));
        }
    }

    private boolean glide(UUID uuid, Drive drive, long now) {
        if (drives.get(uuid) != drive) {
            return false;
        }
        DriveOrder order = drive.order;
        if (order == null || drive.idle) {
            return true;
        }
        float[] look = drive.packets.turns() ? drive.pace.look(order, now) : null;
        if (look != null) {
            drive.packets.look(look[0], look[1]);
        }
        double[] shove = drive.pace.shove(order, now);
        if (shove != null) {
            drive.packets.shove(shove);
        }
        return true;
    }

    private void hold(Player player, Drive drive) {
        drive.bar = BossBar.bossBar(
                Component.text("The server owner is controlling you."),
                1f,
                BossBar.Color.RED,
                BossBar.Overlay.PROGRESS);
        player.showBossBar(drive.bar);
        for (String name : new String[] {"movement_speed", "jump_strength"}) {
            AttributeInstance value = attribute(player, name);
            if (value != null) {
                value.removeModifier(key);
                value.addTransientModifier(new AttributeModifier(key, -1, AttributeModifier.Operation.MULTIPLY_SCALAR_1, EquipmentSlotGroup.ANY));
            }
        }
    }

    private void release(Player player, Drive drive, String why) {
        if (!drives.remove(player.getUniqueId(), drive)) {
            return;
        }
        ended.put(player.getUniqueId(), new Ended(why, System.currentTimeMillis()));
        if (drive.task != null) {
            drive.task.cancel();
        }
        if (drive.bar != null) {
            player.hideBossBar(drive.bar);
        }
        if (drive.order != null) {
            drive.hands.end(new PaperHands(player, drive.order));
        }
        for (String name : new String[] {"movement_speed", "jump_strength"}) {
            AttributeInstance value = attribute(player, name);
            if (value != null) {
                value.removeModifier(key);
            }
        }
    }

    private static AttributeInstance attribute(Player player, String name) {
        Attribute found = Registry.ATTRIBUTE.get(NamespacedKey.minecraft(name));
        if (found == null) {
            found = Registry.ATTRIBUTE.get(NamespacedKey.minecraft("generic." + name));
        }
        return found == null ? null : player.getAttribute(found);
    }

    private static void turn(Player player, DriveOrder order) {
        Location at = player.getLocation();
        float away = Math.abs(((at.getYaw() - order.yaw()) % 360 + 540) % 360 - 180);
        if (away < 0.5f && Math.abs(at.getPitch() - order.pitch()) < 0.5f) {
            return;
        }
        try {
            player.setRotation(order.yaw(), order.pitch());
        } catch (UnsupportedOperationException older) {
            at.setYaw(order.yaw());
            at.setPitch(order.pitch());
            player.teleport(at, TeleportFlag.Relative.values());
        }
    }

    private static void push(Player player, Drive drive, DriveOrder order) {
        AttributeInstance speed = attribute(player, "movement_speed");
        PotionEffect spring = player.getPotionEffect(PotionEffectType.JUMP_BOOST);
        Material below = player.getLocation().subtract(0, 0.5, 0).getBlock().getType();
        drive.pace.force(
                drive.stride.step(order, drive.hands.sneaks(), drive.hands.sprints(), new DriveStride.Body(
                        ((Entity) player).isOnGround(),
                        player.isFlying(),
                        player.isInWater() || player.isInLava(),
                        player.isClimbing(),
                        speed == null ? DriveStride.PLAIN_SPEED : speed(speed),
                        below.isBlock() ? below.getSlipperiness() : DriveStride.PLAIN_SLIP,
                        spring == null ? 0 : 0.1 * (spring.getAmplifier() + 1),
                        player.getLocation().getY())),
                System.currentTimeMillis());
    }

    private static double speed(AttributeInstance held) {
        double plain = held.getBaseValue();
        double shares = 1;
        double times = 1;
        for (AttributeModifier one : held.getModifiers()) {
            String id = one.getKey().toString();
            if (one.getAmount() == -1 && id.endsWith(":driven") || id.equals("minecraft:sprinting")) {
                continue;
            }
            switch (one.getOperation()) {
                case ADD_NUMBER -> plain += one.getAmount();
                case ADD_SCALAR -> shares += one.getAmount();
                case MULTIPLY_SCALAR_1 -> times *= 1 + one.getAmount();
            }
        }
        return Math.max(0, plain * shares * times);
    }

    static Vector ahead(DriveOrder order) {
        double[] ahead = order.ahead();
        return new Vector(ahead[0], ahead[1], ahead[2]);
    }

    static Entity facing(Player player, DriveOrder order) {
        RayTraceResult found = player.getWorld().rayTrace(
                player.getEyeLocation(),
                ahead(order),
                HIT_REACH,
                FluidCollisionMode.NEVER,
                true,
                0.1,
                one -> one != player && !(one instanceof Player other && other.getGameMode() == GameMode.SPECTATOR));
        return found == null ? null : found.getHitEntity();
    }

    static boolean hit(Player player, DriveOrder order) {
        player.swingMainHand();
        Entity found = facing(player, order);
        if (found != null) {
            player.attack(found);
        }
        return found != null;
    }

    static RayTraceResult block(Player player, DriveOrder order) {
        RayTraceResult found = player.getWorld().rayTraceBlocks(player.getEyeLocation(), ahead(order), USE_REACH, FluidCollisionMode.NEVER, false);
        return found == null || found.getHitBlock() == null || found.getHitBlockFace() == null ? null : found;
    }

    static boolean use(Player player, DriveOrder order) throws ReflectiveOperationException {
        RayTraceResult found = block(player, order);
        if (found == null) {
            return false;
        }
        Block block = found.getHitBlock();
        Vector at = found.getHitPosition();
        Object handle = player.getClass().getMethod("getHandle").invoke(player);
        ClassLoader from = handle.getClass().getClassLoader();
        Class<?> spot = from.loadClass("net.minecraft.world.phys.Vec3");
        Class<?> side = from.loadClass("net.minecraft.core.Direction");
        Class<?> place = from.loadClass("net.minecraft.core.BlockPos");
        Object result = from.loadClass("net.minecraft.world.phys.BlockHitResult")
                .getConstructor(spot, side, place, boolean.class)
                .newInstance(
                        spot.getConstructor(double.class, double.class, double.class).newInstance(at.getX(), at.getY(), at.getZ()),
                        constant(side, found.getHitBlockFace().name()),
                        place.getConstructor(int.class, int.class, int.class).newInstance(block.getX(), block.getY(), block.getZ()),
                        false);
        Object hand = constant(from.loadClass("net.minecraft.world.InteractionHand"), "MAIN_HAND");
        Object level = handle.getClass().getMethod("level").invoke(handle);
        Object item = handle.getClass().getMethod("getMainHandItem").invoke(handle);
        Field field = handle.getClass().getField("gameMode");
        Object mode = field.get(handle);
        for (Method one : mode.getClass().getMethods()) {
            if (one.getName().equals("useItemOn") && one.getParameterCount() == 5) {
                boolean done = PaperHands.took(one.invoke(mode, handle, level, item, hand, result));
                if (done) {
                    player.swingMainHand();
                }
                return done;
            }
        }
        throw new NoSuchMethodException("useItemOn");
    }

    static Object constant(Class<?> type, String name) throws ReflectiveOperationException {
        return type.getField(name).get(null);
    }

    private void refuse(Entity who, Cancellable event) {
        Drive drive = who instanceof Player ? drives.get(who.getUniqueId()) : null;
        if (drive != null && !drive.acting) {
            event.setCancelled(true);
        }
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        Drive drive = drives.get(event.getPlayer().getUniqueId());
        if (drive != null) {
            release(event.getPlayer(), drive, "left");
        }
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onInteract(PlayerInteractEvent event) {
        if (event.getAction() != Action.PHYSICAL) {
            refuse(event.getPlayer(), event);
        }
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onTouch(PlayerInteractEntityEvent event) {
        refuse(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onTouchAt(PlayerInteractAtEntityEvent event) {
        refuse(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onBreak(BlockBreakEvent event) {
        refuse(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onPlace(BlockPlaceEvent event) {
        refuse(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onHurt(EntityDamageByEntityEvent event) {
        refuse(event.getDamager(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onDrop(PlayerDropItemEvent event) {
        refuse(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onClick(InventoryClickEvent event) {
        refuse(event.getWhoClicked(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onDrag(InventoryDragEvent event) {
        refuse(event.getWhoClicked(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onSwap(PlayerSwapHandItemsEvent event) {
        refuse(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onHeld(PlayerItemHeldEvent event) {
        refuse(event.getPlayer(), event);
    }
}
