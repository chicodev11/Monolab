package cc.mnlab.addon;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.type.Fence;
import org.bukkit.block.data.type.Gate;
import org.bukkit.block.data.type.GlassPane;
import org.bukkit.block.data.type.RedstoneWire;
import org.bukkit.block.data.type.Stairs;
import org.bukkit.block.data.type.Wall;

final class BlockJoins {
    private static final BlockFace[] SIDES = {BlockFace.UP, BlockFace.DOWN, BlockFace.NORTH, BlockFace.SOUTH, BlockFace.EAST, BlockFace.WEST};
    private static volatile Game game;
    private static volatile boolean unknown;

    private record Game(Constructor<?> spot, Method shape, Method stateOf, Method dataOf) {}

    private BlockJoins() {}

    static void mend(List<Block> fresh, Consumer<Block> changed) {
        if (fresh.isEmpty() || unknown) {
            return;
        }
        Set<Block> all = new LinkedHashSet<>();
        for (Block one : fresh) {
            add(all, one);
            for (BlockFace side : SIDES) {
                int x = one.getX() + side.getModX(), z = one.getZ() + side.getModZ();
                if (one.getWorld().isChunkLoaded(x >> 4, z >> 4)) {
                    add(all, one.getRelative(side));
                }
            }
        }
        try {
            for (Block one : all) {
                BlockData now = one.getBlockData();
                BlockData next = shaped(one, now);
                if (next.getMaterial() == now.getMaterial() && !next.equals(now)) {
                    one.setBlockData(next, false);
                    changed.accept(one);
                }
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError other) {
            unknown = true;
        }
    }

    private static void add(Set<Block> all, Block one) {
        BlockData data = one.getBlockData();
        if (data instanceof Fence || data instanceof GlassPane || data instanceof Wall || data instanceof Stairs || data instanceof Gate || data instanceof RedstoneWire) {
            all.add(one);
        }
    }

    private static Method maker(Class<?> craft, Class<?> state) throws NoSuchMethodException {
        try {
            return craft.getMethod("createData", state);
        } catch (NoSuchMethodException older) {
            return craft.getMethod("fromData", state);
        }
    }

    private static BlockData shaped(Block block, BlockData now) throws ReflectiveOperationException {
        Object level = block.getWorld().getClass().getMethod("getHandle").invoke(block.getWorld());
        Game known = game;
        if (known == null) {
            ClassLoader from = level.getClass().getClassLoader();
            Class<?> state = from.loadClass("net.minecraft.world.level.block.state.BlockState");
            Class<?> spot = from.loadClass("net.minecraft.core.BlockPos");
            Class<?> craft = from.loadClass("org.bukkit.craftbukkit.block.data.CraftBlockData");
            known = new Game(
                    spot.getConstructor(int.class, int.class, int.class),
                    from.loadClass("net.minecraft.world.level.block.Block")
                            .getMethod("updateFromNeighbourShapes", state, from.loadClass("net.minecraft.world.level.LevelAccessor"), spot),
                    craft.getMethod("getState"),
                    maker(craft, state));
            game = known;
        }
        Object at = known.spot().newInstance(block.getX(), block.getY(), block.getZ());
        return (BlockData) known.dataOf().invoke(null, known.shape().invoke(null, known.stateOf().invoke(now), level, at));
    }
}
