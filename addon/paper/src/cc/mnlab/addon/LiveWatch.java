package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Sound;
import org.bukkit.SoundGroup;
import org.bukkit.World;
import io.papermc.paper.event.player.AsyncChatEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.data.type.Bed;
import org.bukkit.entity.Ageable;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.util.BoundingBox;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerAnimationEvent;
import org.bukkit.event.player.PlayerAnimationType;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.plugin.Plugin;

final class LiveWatch implements Listener {
    static final long TICKS = LiveFeed.TICKS;

    private static final double STEP = 1.67;
    private static final double HEARD = 16;

    private static final class Watched {
        private PacketEar ear;
        private Location last;
        private double walked;
    }

    private record Glance(String view, Map<Integer, Consumer<LiveFeed.Sheet>> things) {
        void show(UUID uuid, LiveFeed.Sheet sheet) {
            if (view != null) {
                sheet.view(uuid, view);
            }
            things.forEach((id, thing) -> {
                if (!sheet.full() && sheet.fresh(id)) {
                    thing.accept(sheet);
                }
            });
        }
    }

    private final LiveFeed feed;
    private final BlockEars ears;
    private final SectionWatch sections = new SectionWatch();
    private final Map<UUID, Watched> watched = new ConcurrentHashMap<>();
    private final Map<UUID, Glance> glances = new ConcurrentHashMap<>();
    private final Set<UUID> asked = ConcurrentHashMap.newKeySet();
    private final Plugin plugin;

    private final PlayerDriver driver;

    LiveWatch(Plugin plugin, Path folder, PlayerDriver driver, BiConsumer<String, Throwable> onTrouble) {
        this.plugin = plugin;
        this.driver = driver;
        this.feed = new LiveFeed(folder, onTrouble);
        this.feed.driver(driver::hear);
        this.feed.ground(new FreshChunks(new PaperFresh(plugin, sections)));
        this.ears = new BlockEars(feed, BlockPackets::read);
    }

    private void tendEars() {
        Set<UUID> here = new HashSet<>();
        if (feed.on()) {
            for (Player player : Bukkit.getOnlinePlayers()) {
                here.add(player.getUniqueId());
                ears.tend(player.getUniqueId(), player.getWorld().getKey().toString(), () -> BlockPackets.listenerOf(player));
            }
        }
        ears.keep(here);
    }

    void check() {
        feed.check();
        tendEars();
        sections.tick(feed);
        watched.entrySet().removeIf(one -> {
            boolean gone = !feed.eyes().contains(one.getKey()) || Bukkit.getPlayer(one.getKey()) == null;
            if (gone && one.getValue().ear != null) {
                one.getValue().ear.off();
            }
            return gone;
        });
    }

    @EventHandler
    public void onChunkLoad(ChunkLoadEvent event) {
        feed.appeared(event.getWorld().getKey().toString(), event.getChunk().getX(), event.getChunk().getZ());
    }

    boolean on() {
        return feed.on();
    }

    void changed(String world, int x, int y, int z, String state) {
        feed.changed(world, x, y, z, state);
    }

    void listen() {
        feed.listen();
    }

    void stop() {
        watched.values().stream().filter(one -> one.ear != null).forEach(one -> one.ear.off());
        watched.clear();
        ears.keep(Set.of());
        driver.stop();
        feed.stop();
    }

    void publish(WatchLine.Frame frame) {
        feed.publish(frame);
    }

    WatchLine.Frame snapshot(Collection<? extends Player> players) {
        LiveFeed.Sheet sheet = feed.sheet();
        for (Player player : players) {
            Location spot = player.getLocation();
            if (spot.getWorld() == null) {
                continue;
            }
            Material held = player.getInventory().getItemInMainHand().getType();
            sheet.player(
                    player.getName(),
                    player.getUniqueId(),
                    spot.getWorld().getKey().toString(),
                    spot.getX(),
                    spot.getY(),
                    spot.getZ(),
                    spot.getYaw(),
                    spot.getPitch(),
                    player.getBodyYaw(),
                    player.isSneaking(),
                    LiveFeed.pose(player.getPose().name(), player.isInWater(), player.isInsideVehicle()),
                    bedOf(player),
                    held.isAir() ? null : held.getKey().toString(),
                    PaperWear.of(player),
                    player.isDead());
        }
        if (Regions.FOLIA) {
            glances.keySet().removeIf(one -> Bukkit.getPlayer(one) == null);
            for (Player player : players) {
                Glance last = glances.get(player.getUniqueId());
                if (last != null) {
                    last.show(player.getUniqueId(), sheet);
                }
                look(player, !sheet.full());
            }
        } else {
            for (UUID uuid : feed.eyes()) {
                Player player = Bukkit.getPlayer(uuid);
                if (player != null) {
                    sheet.view(uuid, EyesView.of(player, listenTo(player), driver));
                }
            }
            for (Player player : players) {
                if (sheet.full()) {
                    break;
                }
                for (Entity one : Regions.near(player, LiveFeed.REACH, LiveFeed.REACH / 2)) {
                    if (sheet.full()) {
                        break;
                    }
                    if (!(one instanceof Player) && sheet.fresh(one.getEntityId())) {
                        note(one).accept(sheet);
                    }
                }
            }
        }
        for (World world : Bukkit.getWorlds()) {
            sheet.world(world.getKey().toString(), world.getTime(), world.hasStorm());
        }
        return sheet.end();
    }

    private void look(Player player, boolean around) {
        UUID uuid = player.getUniqueId();
        if (!asked.add(uuid)) {
            return;
        }
        boolean queued = player.getScheduler().run(plugin, task -> {
            try {
                String view = feed.eyes().contains(uuid) ? EyesView.of(player, listenTo(player), driver) : null;
                Glance before = glances.get(uuid);
                Map<Integer, Consumer<LiveFeed.Sheet>> things = before == null ? Map.of() : before.things();
                if (around) {
                    things = new LinkedHashMap<>();
                    for (Entity one : Regions.near(player, LiveFeed.REACH, LiveFeed.REACH / 2)) {
                        if (things.size() >= LiveFeed.MOST_THINGS) {
                            break;
                        }
                        if (!(one instanceof Player)) {
                            things.put(one.getEntityId(), note(one));
                        }
                    }
                }
                glances.put(uuid, new Glance(view, things));
            } catch (RuntimeException trouble) {
                feed.trouble("Some of the live view can't be shown on this server.", trouble);
            } finally {
                asked.remove(uuid);
            }
        }, () -> asked.remove(uuid)) != null;
        if (!queued) {
            asked.remove(uuid);
        }
    }

    private static Integer bedOf(Player player) {
        return player.isSleeping() ? bedAt(player.getLocation()) : null;
    }

    private static Integer bedAt(Location spot) {
        try {
            if (spot.getBlock().getBlockData() instanceof Bed bed) {
                return switch (bed.getFacing()) {
                    case SOUTH -> 0;
                    case WEST -> 90;
                    case NORTH -> 180;
                    default -> 270;
                };
            }
        } catch (RuntimeException elsewhere) {
            return null;
        }
        return null;
    }

    private static Consumer<LiveFeed.Sheet> note(Entity one) {
        Location spot = one.getLocation();
        BoundingBox box = one.getBoundingBox();
        int id = one.getEntityId();
        UUID uuid = one.getUniqueId();
        String type = one.getType().getKey().toString();
        String world = spot.getWorld().getKey().toString();
        double width = Math.max(box.getWidthX(), box.getWidthZ()), height = box.getHeight();
        String group = one instanceof Enemy ? "h" : one instanceof Ageable ? "p" : one instanceof Item ? "i" : "o";
        String item = one instanceof Item dropped ? dropped.getItemStack().getType().getKey().toString() : null;
        String name = one.customName() == null ? null : PlainTextComponentSerializer.plainText().serialize(one.customName());
        String hand = one instanceof LivingEntity living ? PaperWear.hand(living) : null;
        String wear = one instanceof LivingEntity living ? PaperWear.of(living) : null;
        boolean dead = one.isDead();
        boolean asleep = one instanceof LivingEntity living && living.isSleeping();
        String pose = asleep ? "sleep" : null;
        Integer bed = asleep ? bedAt(spot) : null;
        return sheet -> sheet.thing(id, uuid, type, world, spot.getX(), spot.getY(), spot.getZ(), spot.getYaw(), width, height, group, item, name, pose, bed, hand, wear, dead);
    }

    private PacketEar listenTo(Player player) {
        Watched one = watched.computeIfAbsent(player.getUniqueId(), key -> new Watched());
        if (one.ear == null || !one.ear.open()) {
            try {
                one.ear = PacketEar.on(feed, player);
            } catch (ReflectiveOperationException | RuntimeException | LinkageError unknown) {
                feed.trouble("Sounds and titles can't be shown in the first-person view on this server version.", unknown);
            }
        }
        steps(player, one);
        return one.ear;
    }

    @SuppressWarnings("deprecation")
    private void steps(Player player, Watched one) {
        Location now = player.getLocation();
        Location last = one.last;
        one.last = now;
        if (last == null || last.getWorld() != now.getWorld() || player.isSneaking() || player.isFlying() || !player.isOnGround()) {
            return;
        }
        double moved = Math.hypot(now.getX() - last.getX(), now.getZ() - last.getZ());
        one.walked += moved > 4 ? 0 : moved;
        if (one.walked < STEP) {
            return;
        }
        one.walked %= STEP;
        Block under = now.clone().subtract(0, 0.2, 0).getBlock();
        if (!under.getType().isAir()) {
            SoundGroup group = under.getBlockData().getSoundGroup();
            hear(player, group.getStepSound(), group.getVolume() * 0.15, group.getPitch(), now);
        }
    }

    private void hear(Player player, Sound sound, double volume, double pitch, Location at) {
        String id = ((net.kyori.adventure.sound.Sound.Type) sound).key().asString();
        feed.sound(player.getUniqueId(), id, volume, pitch, new double[] {at.getX(), at.getY(), at.getZ()}, null);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onSwing(PlayerAnimationEvent event) {
        if (event.getAnimationType() == PlayerAnimationType.ARM_SWING) {
            feed.swing(event.getPlayer().getUniqueId());
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChat(AsyncChatEvent event) {
        if (on()) {
            feed.chat(event.getPlayer().getName(), PlainTextComponentSerializer.plainText().serialize(event.message()));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent event) {
        add(event.getPlayer(), event.getBlock(), false);
        SoundGroup group = event.getBlock().getBlockData().getSoundGroup();
        Location at = event.getBlock().getLocation().add(0.5, 0.5, 0.5);
        for (UUID uuid : feed.eyes()) {
            Player near = Bukkit.getPlayer(uuid);
            if (near != null && near.getWorld() == at.getWorld() && near.getLocation().distanceSquared(at) < HEARD * HEARD) {
                hear(near, group.getBreakSound(), (group.getVolume() + 1) / 2, group.getPitch() * 0.8, at);
            }
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent event) {
        add(event.getPlayer(), event.getBlockPlaced(), true);
        SoundGroup group = event.getBlockPlaced().getBlockData().getSoundGroup();
        hear(event.getPlayer(), group.getPlaceSound(), (group.getVolume() + 1) / 2, group.getPitch() * 0.8, event.getBlockPlaced().getLocation().add(0.5, 0.5, 0.5));
    }

    private void add(Player player, Block block, boolean place) {
        if (on()) {
            feed.block(
                    player.getName(),
                    block.getWorld().getKey().toString(),
                    block.getX(),
                    block.getY(),
                    block.getZ(),
                    place,
                    place ? block.getBlockData().getAsString() : null);
        }
    }
}
