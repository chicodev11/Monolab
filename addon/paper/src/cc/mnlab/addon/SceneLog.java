package cc.mnlab.addon;

import io.papermc.paper.event.player.AsyncChatEvent;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.plugin.Plugin;

final class SceneLog implements Listener {
    private final SceneBook book;
    private final Plugin plugin;
    private final Map<UUID, List<Mob>> crowds = new ConcurrentHashMap<>();

    private record Mob(int id, String type, String world, double x, double y, double z, float yaw, double height, String name) {}

    SceneLog(Plugin plugin, SceneBook book) {
        this.plugin = plugin;
        this.book = book;
    }

    void sample(Collection<? extends Player> players) {
        long now = System.currentTimeMillis();
        Set<UUID> here = new HashSet<>();
        players.forEach(one -> here.add(one.getUniqueId()));
        if (!book.begin(now, here)) {
            return;
        }
        for (Player player : players) {
            var top = player.getAttribute(Attribute.MAX_HEALTH);
            book.vital(player.getUniqueId(), player.getName(), player.isDead() ? 0 : player.getHealth(), top == null ? 20 : top.getValue(),
                    player.getFoodLevel(), now);
        }
        Set<Integer> seen = new HashSet<>();
        crowds.keySet().retainAll(here);
        for (Player player : players) {
            if (Regions.FOLIA) {
                player.getScheduler().run(plugin, task -> crowds.put(player.getUniqueId(), around(player)), null);
            } else {
                crowds.put(player.getUniqueId(), around(player));
            }
            for (Mob one : crowds.getOrDefault(player.getUniqueId(), List.of())) {
                if (seen.size() < SceneBook.MOST_MOBS && seen.add(one.id())) {
                    book.mob(one.id(), one.type(), one.world(), one.x(), one.y(), one.z(), one.yaw(), one.height(), one.name(), now);
                }
            }
        }
        book.gone(seen, now);
    }

    private static List<Mob> around(Player player) {
        List<Mob> out = new ArrayList<>();
        for (Entity one : Regions.near(player, SceneBook.REACH, SceneBook.REACH)) {
            if (out.size() >= SceneBook.MOST_MOBS) {
                break;
            }
            boolean kept = one instanceof LivingEntity && !(one instanceof Player) && !(one instanceof ArmorStand) || one instanceof TNTPrimed;
            if (kept && !one.isDead()) {
                Location spot = one.getLocation();
                out.add(new Mob(one.getEntityId(), one.getType().getKey().toString(), spot.getWorld().getKey().toString(), spot.getX(), spot.getY(), spot.getZ(),
                        spot.getYaw(), one.getHeight(), one.customName() == null ? null : PlainTextComponentSerializer.plainText().serialize(one.customName())));
            }
        }
        return out;
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDeath(PlayerDeathEvent event) {
        book.hold();
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onExplode(EntityExplodeEvent event) {
        if (!event.blockList().isEmpty()) {
            book.hold();
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBlast(BlockExplodeEvent event) {
        if (!event.blockList().isEmpty()) {
            book.hold();
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent event) {
        book.broke(event.getPlayer().getUniqueId(), event.getBlock().getType().getKey().getKey());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChat(AsyncChatEvent event) {
        if (book.on()) {
            book.said(event.getPlayer().getName(), PlainTextComponentSerializer.plainText().serialize(event.message()));
        }
    }

    void flush() {
        book.flush();
    }
}
