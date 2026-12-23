package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.Collection;
import java.util.function.BiConsumer;
import org.bukkit.Bukkit;
import org.bukkit.Location;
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

    private final LiveFeed feed;

    LiveWatch(Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.feed = new LiveFeed(folder, onTrouble);
    }

    void check() {
        feed.check();
    }

    boolean on() {
        return feed.on();
    }

    void listen() {
        feed.listen();
    }

    void stop() {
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
                    held.isAir() ? null : held.getKey().toString());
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
                        one.customName() == null ? null : PlainTextComponentSerializer.plainText().serialize(one.customName()));
            }
        }
        for (World world : Bukkit.getWorlds()) {
            sheet.world(world.getKey().toString(), world.getTime(), world.hasStorm());
        }
        return sheet.end();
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
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent event) {
        add(event.getPlayer(), event.getBlockPlaced(), true);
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
