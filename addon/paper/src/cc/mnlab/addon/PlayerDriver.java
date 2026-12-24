package cc.mnlab.addon;

import io.papermc.paper.entity.TeleportFlag;
import io.papermc.paper.threadedregions.scheduler.ScheduledTask;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.Locale;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.BiConsumer;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.FluidCollisionMode;
import org.bukkit.GameMode;
import org.bukkit.Location;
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
import org.bukkit.event.player.PlayerToggleSneakEvent;
import org.bukkit.inventory.EquipmentSlotGroup;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.RayTraceResult;
import org.bukkit.util.Vector;

final class PlayerDriver implements Listener {
    static final long LIMIT_MS = 5 * 60_000;
    private static final long SILENT_MS = 2_000;
    private static final long TWICE_MS = 800;
    private static final long LET_GO_MS = 60_000;
    private static final long TOLD_MS = 5_000;
    private static final double WALK = 0.2159;
    private static final double LEAP = 0.42;
    private static final double REST = -0.0784;
    private static final double HIT_REACH = 3;
    private static final double USE_REACH = 4.5;
    private static final int LONGEST_LEAP = 60;
    private static final int MOST_ACTS = 4;

    private enum Act { HIT, USE }

    record Order(double forward, double left, boolean jump, float yaw, float pitch) {
        static Order of(String[] parts) {
            double forward = Double.parseDouble(parts[2]);
            double left = Double.parseDouble(parts[3]);
            float yaw = Float.parseFloat(parts[5]);
            float pitch = Float.parseFloat(parts[6]);
            if (!Double.isFinite(forward) || !Double.isFinite(left) || !Float.isFinite(yaw) || !Float.isFinite(pitch)) {
                throw new NumberFormatException("order");
            }
            double length = Math.max(1, Math.hypot(forward, left));
            return new Order(forward / length, left / length, "1".equals(parts[4]), yaw % 360, Math.max(-90, Math.min(90, pitch)));
        }

        boolean still() {
            return forward == 0 && left == 0 && !jump;
        }

        Vector push(double speed) {
            double angle = Math.toRadians(yaw);
            return new Vector(
                    (left * Math.cos(angle) - forward * Math.sin(angle)) * speed,
                    0,
                    (forward * Math.cos(angle) + left * Math.sin(angle)) * speed);
        }

        Vector ahead() {
            double turn = Math.toRadians(yaw);
            double tilt = Math.toRadians(pitch);
            return new Vector(-Math.sin(turn) * Math.cos(tilt), -Math.sin(tilt), Math.cos(turn) * Math.cos(tilt));
        }
    }

    private static final class Drive {
        private final long started = System.currentTimeMillis();
        private final Queue<Act> acts = new ConcurrentLinkedQueue<>();
        private volatile long heard = started;
        private volatile Order order;
        private volatile String over;
        private ScheduledTask task;
        private BossBar bar;
        private double fall = REST;
        private int leap;
        private boolean left;
        private boolean moved;
        private boolean acting;
        private long sneaked;
    }

    private record Ended(String why, long at) {}

    private final Plugin plugin;
    private final NamespacedKey key;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Map<UUID, Drive> drives = new ConcurrentHashMap<>();
    private final Map<UUID, Ended> ended = new ConcurrentHashMap<>();
    private final Map<UUID, Long> escapes = new ConcurrentHashMap<>();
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
                        drive.order = Order.of(parts);
                        drive.heard = System.currentTimeMillis();
                    } catch (NumberFormatException broken) {
                        return;
                    }
                }
            }
            case "hit" -> act(drive, Act.HIT);
            case "use" -> act(drive, Act.USE);
            default -> {}
        }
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
        Long escape = escapes.get(uuid);
        if (escape != null && System.currentTimeMillis() - escape < LET_GO_MS) {
            ended.put(uuid, new Ended("resting", System.currentTimeMillis()));
            return;
        }
        escapes.remove(uuid);
        Drive drive = new Drive();
        if (drives.putIfAbsent(uuid, drive) != null) {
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
            out.put("driven", Math.max(0, (LIMIT_MS - (System.currentTimeMillis() - drive.started)) / 1000));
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
    }

    private void tick(Player player, Drive drive, ScheduledTask task) {
        long now = System.currentTimeMillis();
        String over = drive.over;
        if (over == null) {
            if (now - drive.heard > SILENT_MS) {
                over = "lost";
            } else if (now - drive.started > LIMIT_MS) {
                over = "time";
            } else if (player.isDead() || player.isInsideVehicle() || player.isSleeping() || player.isGliding()
                    || player.getGameMode() == GameMode.SPECTATOR) {
                over = "busy";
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
        drive.bar.progress(Math.max(0f, 1f - (now - drive.started) / (float) LIMIT_MS));
        Order order = drive.order;
        if (order == null) {
            return;
        }
        turn(player, order);
        push(player, drive, order);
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
    }

    private void hold(Player player, Drive drive) {
        boolean korean = Locale.KOREAN.getLanguage().equals(player.locale().getLanguage());
        drive.bar = BossBar.bossBar(
                Component.text(korean
                        ? "서버 관리자가 조종하고 있어요. 웅크리기를 두 번 누르면 풀려요."
                        : "The server owner is controlling you. Sneak twice to break free."),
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
        if (why.equals("escaped")) {
            escapes.put(player.getUniqueId(), System.currentTimeMillis());
        }
        if (drive.task != null) {
            drive.task.cancel();
        }
        if (drive.bar != null) {
            player.hideBossBar(drive.bar);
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

    private static void turn(Player player, Order order) {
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

    private static void push(Player player, Drive drive, Order order) {
        boolean ground = ((Entity) player).isOnGround();
        boolean floating = player.isInWater() || player.isInLava();
        double up;
        if (player.isFlying()) {
            up = order.jump() ? 0.3 : 0;
            drive.leap = 0;
        } else if (floating) {
            up = order.jump() ? 0.12 : -0.04;
            drive.leap = 0;
        } else if (player.isClimbing()) {
            up = order.jump() || order.forward() > 0 ? 0.12 : 0;
            drive.leap = 0;
        } else if (drive.leap > 0) {
            drive.left |= !ground;
            drive.fall = (drive.fall - 0.08) * 0.98;
            up = drive.fall;
            drive.leap = (ground && drive.left) || drive.leap > LONGEST_LEAP ? 0 : drive.leap + 1;
        } else if (!ground) {
            drive.fall = (drive.fall - 0.08) * 0.98;
            up = drive.fall;
        } else if (order.jump()) {
            drive.fall = LEAP;
            drive.leap = 1;
            drive.left = false;
            up = LEAP;
        } else {
            drive.fall = REST;
            up = REST;
        }
        boolean moves = !order.still() || drive.leap > 0;
        if (moves || drive.moved) {
            player.setVelocity(order.push(floating ? WALK / 2 : WALK).setY(up));
        }
        drive.moved = moves;
    }

    private static void hit(Player player, Order order) {
        player.swingMainHand();
        RayTraceResult found = player.getWorld().rayTrace(
                player.getEyeLocation(),
                order.ahead(),
                HIT_REACH,
                FluidCollisionMode.NEVER,
                true,
                0.1,
                one -> one != player && !(one instanceof Player other && other.getGameMode() == GameMode.SPECTATOR));
        if (found != null && found.getHitEntity() != null) {
            player.attack(found.getHitEntity());
        }
    }

    private static void use(Player player, Order order) throws ReflectiveOperationException {
        RayTraceResult found = player.getWorld().rayTraceBlocks(player.getEyeLocation(), order.ahead(), USE_REACH, FluidCollisionMode.NEVER, false);
        if (found == null || found.getHitBlock() == null || found.getHitBlockFace() == null) {
            return;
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
                one.invoke(mode, handle, level, item, hand, result);
                player.swingMainHand();
                return;
            }
        }
        throw new NoSuchMethodException("useItemOn");
    }

    private static Object constant(Class<?> type, String name) throws ReflectiveOperationException {
        return type.getField(name).get(null);
    }

    private void refuse(Entity who, Cancellable event) {
        Drive drive = who instanceof Player ? drives.get(who.getUniqueId()) : null;
        if (drive != null && !drive.acting) {
            event.setCancelled(true);
        }
    }

    @EventHandler
    public void onSneak(PlayerToggleSneakEvent event) {
        Drive drive = drives.get(event.getPlayer().getUniqueId());
        if (drive == null || !event.isSneaking()) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now - drive.sneaked <= TWICE_MS) {
            release(event.getPlayer(), drive, "escaped");
        }
        drive.sneaked = now;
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
