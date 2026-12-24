package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Sound;
import org.bukkit.SoundGroup;
import org.bukkit.World;
import io.papermc.paper.event.player.AsyncChatEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.Ageable;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.util.BoundingBox;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerAnimationEvent;
import org.bukkit.event.player.PlayerAnimationType;

final class LiveWatch implements Listener {
    static final long TICKS = LiveFeed.TICKS;

    private static final double STEP = 1.67;
    private static final double HEARD = 16;

    private static final class Watched {
        private PacketEar ear;
        private Location last;
        private double walked;
    }

    private final LiveFeed feed;
    private final BlockEars ears;
    private final Map<UUID, Watched> watched = new HashMap<>();

    private final PlayerDriver driver;

    LiveWatch(Path folder, PlayerDriver driver, BiConsumer<String, Throwable> onTrouble) {
        this.driver = driver;
        this.feed = new LiveFeed(folder, onTrouble);
        this.feed.driver(driver::hear);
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
        watched.entrySet().removeIf(one -> {
            boolean gone = !feed.eyes().contains(one.getKey()) || Bukkit.getPlayer(one.getKey()) == null;
            if (gone && one.getValue().ear != null) {
                one.getValue().ear.off();
            }
            return gone;
        });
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
                    held.isAir() ? null : held.getKey().toString(),
                    player.isDead());
        }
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
            for (Entity one : player.getNearbyEntities(LiveFeed.REACH, LiveFeed.REACH / 2, LiveFeed.REACH)) {
                if (sheet.full()) {
                    break;
                }
                if (one instanceof Player || !sheet.fresh(one.getEntityId())) {
                    continue;
                }
                Location spot = one.getLocation();
                if (spot.getWorld() == null) {
                    continue;
                }
                BoundingBox box = one.getBoundingBox();
                sheet.thing(
                        one.getEntityId(),
                        one.getUniqueId(),
                        one.getType().getKey().toString(),
                        spot.getWorld().getKey().toString(),
                        spot.getX(),
                        spot.getY(),
                        spot.getZ(),
                        spot.getYaw(),
                        Math.max(box.getWidthX(), box.getWidthZ()),
                        box.getHeight(),
                        one instanceof Enemy ? "h" : one instanceof Ageable ? "p" : one instanceof Item ? "i" : "o",
                        one instanceof Item item ? item.getItemStack().getType().getKey().toString() : null,
                        one.customName() == null ? null : PlainTextComponentSerializer.plainText().serialize(one.customName()),
                        one.isDead());
            }
        }
        for (World world : Bukkit.getWorlds()) {
            sheet.world(world.getKey().toString(), world.getTime(), world.hasStorm());
        }
        return sheet.end();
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
