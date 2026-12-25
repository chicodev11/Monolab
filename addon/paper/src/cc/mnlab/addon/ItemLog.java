package cc.mnlab.addon;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.block.Container;
import org.bukkit.block.DoubleChest;
import org.bukkit.entity.HumanEntity;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;

final class ItemLog implements Listener {
    private record Visit(String player, UUID uuid, Location at, String box, Map<ItemStack, Integer> moved) {}

    private final Plugin plugin;
    private final BlockBook log;
    private final Map<UUID, Visit> visits = new ConcurrentHashMap<>();
    private final Map<Location, ItemStack[]> waiting = new ConcurrentHashMap<>();

    ItemLog(Plugin plugin, BlockBook log) {
        this.plugin = plugin;
        this.log = log;
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onClick(InventoryClickEvent event) {
        watch(event.getWhoClicked(), event.getView().getTopInventory());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDrag(InventoryDragEvent event) {
        watch(event.getWhoClicked(), event.getView().getTopInventory());
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onClose(InventoryCloseEvent event) {
        UUID id = event.getPlayer().getUniqueId();
        Visit visit = visits.get(id);
        if (visit == null) {
            return;
        }
        if (!plugin.isEnabled() || !waiting.containsKey(visit.at())) {
            finish(id, visit);
            return;
        }
        Bukkit.getRegionScheduler().runDelayed(plugin, visit.at(), task -> finish(id, visit), 2L);
    }

    void stop() {
        visits.forEach(this::finish);
    }

    private static Container box(InventoryHolder holder) {
        if (holder instanceof DoubleChest pair) {
            return pair.getLeftSide() instanceof Container left ? left : null;
        }
        return holder instanceof Container one ? one : null;
    }

    private void watch(HumanEntity who, Inventory top) {
        if (!AddonConfig.on("block-log")) {
            return;
        }
        Container box = box(top.getHolder(false));
        if (box == null || !box.isPlaced()) {
            return;
        }
        Location at = box.getLocation();
        Visit visit = visits.get(who.getUniqueId());
        if (visit == null || !visit.at().equals(at)) {
            if (visit != null) {
                finish(who.getUniqueId(), visit);
            }
            visit = new Visit(who.getName(), who.getUniqueId(), at, box.getType().getKey().toString(), new LinkedHashMap<>());
            visits.put(who.getUniqueId(), visit);
        }
        if (waiting.putIfAbsent(at, copy(top)) != null) {
            return;
        }
        Visit mine = visit;
        Bukkit.getRegionScheduler().run(plugin, at, task -> {
            ItemStack[] before = waiting.remove(at);
            if (before != null) {
                count(mine.moved(), before, 1);
                count(mine.moved(), top.getContents(), -1);
            }
        });
    }

    private static ItemStack[] copy(Inventory inventory) {
        ItemStack[] all = inventory.getContents();
        ItemStack[] out = new ItemStack[all.length];
        for (int at = 0; at < all.length; at++) {
            out[at] = all[at] == null ? null : all[at].clone();
        }
        return out;
    }

    private static void count(Map<ItemStack, Integer> into, ItemStack[] stacks, int sign) {
        for (ItemStack one : stacks) {
            if (one != null && !one.isEmpty()) {
                into.merge(one.asOne(), sign * one.getAmount(), Integer::sum);
            }
        }
    }

    private void finish(UUID id, Visit visit) {
        visits.remove(id, visit);
        visit.moved().forEach((stack, taken) -> {
            if (taken == 0) {
                return;
            }
            Location at = visit.at();
            log.item(new HistoryStore.ItemRow(System.currentTimeMillis(), new HistoryStore.Who(visit.player(), visit.uuid().toString()),
                    at.getWorld().getKey().toString(), at.getBlockX(), at.getBlockY(), at.getBlockZ(), taken > 0, Math.abs(taken),
                    stack.getType().getKey().toString(), visit.box(), stack.serializeAsBytes()));
        });
        visit.moved().clear();
    }
}
