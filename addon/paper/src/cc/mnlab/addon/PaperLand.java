package cc.mnlab.addon;

import io.papermc.paper.threadedregions.scheduler.ScheduledTask;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.Container;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.type.Bed;
import org.bukkit.block.data.type.Stairs;
import org.bukkit.block.data.type.TrapDoor;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;

record PaperLand(Plugin plugin, org.bukkit.World world) implements Land<BlockData> {
    static final class Lands implements Land.World<BlockData> {
        private final Plugin plugin;
        private ScheduledTask task;

        Lands(Plugin plugin) {
            this.plugin = plugin;
        }

        @Override
        public Land<BlockData> find(String key) {
            NamespacedKey name = NamespacedKey.fromString(key);
            org.bukkit.World world = name == null ? null : Bukkit.getWorld(name);
            return world == null ? null : new PaperLand(plugin, world);
        }

        @Override
        public void apart(Runnable work) {
            Bukkit.getAsyncScheduler().runNow(plugin, ignored -> work.run());
        }

        @Override
        public void every(Runnable work) {
            task = Bukkit.getAsyncScheduler().runAtFixedRate(plugin, ignored -> work.run(), 250, 250, TimeUnit.MILLISECONDS);
        }

        @Override
        public void halt() {
            if (task != null) {
                task.cancel();
            }
        }
    }

    @Override
    public String key() {
        return world.getKey().toString();
    }

    @Override
    public int bottom() {
        return world.getMinHeight();
    }

    @Override
    public int top() {
        return world.getMaxHeight();
    }

    @Override
    public void at(int chunkX, int chunkZ, Runnable there, Runnable missing) {
        world.getChunkAtAsync(chunkX, chunkZ, false).whenComplete((chunk, failed) -> {
            if (chunk == null) {
                missing.run();
            } else {
                Bukkit.getRegionScheduler().execute(plugin, world, chunkX, chunkZ, there);
            }
        });
    }

    @Override
    public BlockData parse(String name) {
        try {
            return Bukkit.createBlockData(name);
        } catch (IllegalArgumentException unknown) {
            throw new IllegalArgumentException("There is no block called " + name + " on this server.");
        }
    }

    @Override
    public Predicate<BlockData> filter(String name) {
        BlockData only = parse(name);
        return now -> now.matches(only) || air(only) && air(now);
    }

    @Override
    public String text(BlockData state) {
        return state.getAsString();
    }

    @Override
    public String id(BlockData state) {
        return state.getMaterial().getKey().toString();
    }

    @Override
    public boolean air(BlockData state) {
        return state.getMaterial().isAir();
    }

    @Override
    public Land.Twin<BlockData> twin(BlockData state) {
        BlockData twin = state.clone();
        if (twin instanceof Bed bed) {
            bed.setPart(Bed.Part.HEAD);
            return new Land.Twin<>(bed.getFacing().getModX(), 0, bed.getFacing().getModZ(), bed);
        }
        if (twin instanceof Bisected half && !(twin instanceof Stairs) && !(twin instanceof TrapDoor)) {
            half.setHalf(Bisected.Half.TOP);
            return new Land.Twin<>(0, 1, 0, half);
        }
        return null;
    }

    @Override
    public BlockData now(int x, int y, int z) {
        return world.getBlockAt(x, y, z).getBlockData();
    }

    @Override
    public byte[] save(int x, int y, int z) {
        return BlockKeep.save(world.getBlockAt(x, y, z));
    }

    @Override
    public void put(int x, int y, int z, BlockData state, byte[] nbt, boolean items) throws Exception {
        BlockKeep.put(world.getBlockAt(x, y, z), state, nbt, items);
    }

    @Override
    public void mend(List<Land.Spot> fresh, Land.Shown shown) {
        List<Block> blocks = new ArrayList<>();
        fresh.forEach(one -> blocks.add(world.getBlockAt(one.x(), one.y(), one.z())));
        BlockJoins.mend(blocks, block -> shown.at(key(), block.getX(), block.getY(), block.getZ(), block.getBlockData().getAsString()));
    }

    @Override
    public int goods(int x, int y, int z, String stack, int count) {
        if (!(world.getBlockAt(x, y, z).getState(false) instanceof Container box)) {
            return 0;
        }
        Inventory inside = box.getInventory();
        ItemStack sample = ItemStack.deserializeBytes(Base64.getDecoder().decode(stack));
        int wanted = Math.abs(count), moved = 0;
        while (moved < wanted) {
            int some = Math.min(wanted - moved, sample.getMaxStackSize());
            ItemStack part = sample.asQuantity(some);
            Map<Integer, ItemStack> rest = count > 0 ? inside.addItem(part) : inside.removeItem(part);
            int over = rest.values().stream().mapToInt(ItemStack::getAmount).sum();
            moved += some - over;
            if (over > 0) {
                break;
            }
        }
        return moved;
    }
}
