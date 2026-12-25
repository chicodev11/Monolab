package cc.mnlab.addon;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Predicate;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.NbtOps;
import net.minecraft.nbt.Tag;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.Clearable;
import net.minecraft.world.Container;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.ChestBlock;
import net.minecraft.world.level.block.FenceBlock;
import net.minecraft.world.level.block.FenceGateBlock;
import net.minecraft.world.level.block.IronBarsBlock;
import net.minecraft.world.level.block.StairBlock;
import net.minecraft.world.level.block.WallBlock;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.block.state.properties.BlockStateProperties;
import net.minecraft.world.level.block.state.properties.DoubleBlockHalf;
import net.minecraft.world.level.block.state.properties.Property;

record MojangLand(ServerLevel level) implements Land<BlockState> {
    private static final int LONGEST = 256 * 1024;
    private static final long MOST_READ = 64L * 1024 * 1024;
    private static final int QUIET = 2 | 16 | 32;

    static final class Lands implements Land.World<BlockState> {
        private final MinecraftServer server;
        private final Consumer<Runnable> apart;
        private final Consumer<Runnable> every;

        Lands(MinecraftServer server, Consumer<Runnable> apart, Consumer<Runnable> every) {
            this.server = server;
            this.apart = apart;
            this.every = every;
        }

        @Override
        public Land<BlockState> find(String key) {
            for (ServerLevel level : server.getAllLevels()) {
                if (Bridge.dimensionId(level).equals(key)) {
                    return new MojangLand(level);
                }
            }
            return null;
        }

        @Override
        public void apart(Runnable work) {
            apart.accept(work);
        }

        @Override
        public void every(Runnable work) {
            every.accept(work);
        }

        @Override
        public void halt() {}
    }

    static String name(BlockState state) {
        return LiveFeed.state(state.toString());
    }

    static byte[] save(ServerLevel level, BlockPos at) {
        BlockEntity block = level.getBlockEntity(at);
        if (block == null) {
            return null;
        }
        try {
            return pack(block.saveWithFullMetadata(level.registryAccess()));
        } catch (IOException | RuntimeException unknown) {
            return null;
        }
    }

    private static byte[] pack(CompoundTag tag) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        NbtIo.writeCompressed(tag, out);
        return out.size() > LONGEST ? null : out.toByteArray();
    }

    private static CompoundTag unpack(byte[] bytes) throws IOException {
        return NbtIo.readCompressed(new ByteArrayInputStream(bytes), NbtAccounter.create(MOST_READ));
    }

    static byte[] pack(ServerLevel level, ItemStack stack) {
        try {
            Tag tag = ItemStack.CODEC.encodeStart(level.registryAccess().createSerializationContext(NbtOps.INSTANCE), stack).result().orElse(null);
            return tag instanceof CompoundTag one ? pack(one) : null;
        } catch (IOException | RuntimeException unknown) {
            return null;
        }
    }

    @Override
    public String key() {
        return Bridge.dimensionId(level);
    }

    @Override
    public int bottom() {
        return Bridge.bottom(level);
    }

    @Override
    public int top() {
        return Bridge.top(level);
    }

    @Override
    public void at(int chunkX, int chunkZ, Runnable there, Runnable missing) {
        level.getServer().execute(() -> {
            try {
                level.getChunk(chunkX, chunkZ);
            } catch (RuntimeException broken) {
                missing.run();
                return;
            }
            there.run();
        });
    }

    private net.minecraft.commands.arguments.blocks.BlockStateParser.BlockResult read(String name) {
        try {
            return net.minecraft.commands.arguments.blocks.BlockStateParser.parseForBlock(
                    level.registryAccess().lookupOrThrow(Registries.BLOCK), name, false);
        } catch (com.mojang.brigadier.exceptions.CommandSyntaxException unknown) {
            throw new IllegalArgumentException("There is no block called " + name + " on this server.");
        }
    }

    @Override
    public BlockState parse(String name) {
        return read(name).blockState();
    }

    @Override
    public Predicate<BlockState> filter(String name) {
        var only = read(name);
        BlockState wanted = only.blockState();
        Map<Property<?>, Comparable<?>> given = only.properties();
        return now -> wanted.isAir() && now.isAir()
                || now.getBlock() == wanted.getBlock() && given.entrySet().stream().allMatch(one -> now.getValue(one.getKey()).equals(one.getValue()));
    }

    @Override
    public String text(BlockState state) {
        return name(state);
    }

    @Override
    public String id(BlockState state) {
        return BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
    }

    @Override
    public boolean air(BlockState state) {
        return state.isAir();
    }

    @Override
    public Land.Twin<BlockState> twin(BlockState state) {
        if (state.getBlock() instanceof BedBlock) {
            Direction ahead = state.getValue(BlockStateProperties.HORIZONTAL_FACING);
            return new Land.Twin<>(ahead.getStepX(), 0, ahead.getStepZ(), state.setValue(BlockStateProperties.BED_PART, BedPart.HEAD));
        }
        if (state.hasProperty(BlockStateProperties.DOUBLE_BLOCK_HALF)) {
            return new Land.Twin<>(0, 1, 0, state.setValue(BlockStateProperties.DOUBLE_BLOCK_HALF, DoubleBlockHalf.UPPER));
        }
        return null;
    }

    @Override
    public BlockState now(int x, int y, int z) {
        return level.getBlockState(new BlockPos(x, y, z));
    }

    @Override
    public byte[] save(int x, int y, int z) {
        return save(level, new BlockPos(x, y, z));
    }

    @Override
    public void put(int x, int y, int z, BlockState state, byte[] nbt, boolean items) throws IOException {
        BlockPos at = new BlockPos(x, y, z);
        BlockState was = level.getBlockState(at);
        if (nbt != null || was.getBlock() != state.getBlock()) {
            if (level.getBlockEntity(at) != null) {
                level.removeBlockEntity(at);
            }
            if (nbt != null) {
                level.setBlock(at, Blocks.AIR.defaultBlockState(), QUIET);
            }
        }
        level.setBlock(at, state, state.getFluidState().isEmpty() ? QUIET : 3);
        if (nbt == null) {
            return;
        }
        BlockEntity block = level.getBlockEntity(at);
        if (block == null) {
            return;
        }
        Bridge.load(block, unpack(nbt), level.registryAccess());
        if (!items && block instanceof Clearable full) {
            full.clearContent();
        }
        block.setChanged();
        level.sendBlockUpdated(at, state, state, 3);
    }

    @Override
    public void mend(List<Land.Spot> fresh, Land.Shown shown) {
        Set<BlockPos> all = new LinkedHashSet<>();
        for (Land.Spot one : fresh) {
            BlockPos at = new BlockPos(one.x(), one.y(), one.z());
            join(all, at);
            for (Direction side : Direction.values()) {
                BlockPos next = at.relative(side);
                if (level.isLoaded(next)) {
                    join(all, next);
                }
            }
        }
        for (BlockPos at : all) {
            BlockState now = level.getBlockState(at);
            BlockState next = Block.updateFromNeighbourShapes(now, level, at);
            if (next.getBlock() == now.getBlock() && next != now) {
                level.setBlock(at, next, QUIET);
                shown.at(key(), at.getX(), at.getY(), at.getZ(), name(next));
            }
        }
    }

    private void join(Set<BlockPos> all, BlockPos at) {
        Block block = level.getBlockState(at).getBlock();
        if (block instanceof FenceBlock || block instanceof IronBarsBlock || block instanceof WallBlock || block instanceof StairBlock
                || block instanceof FenceGateBlock || block == Blocks.REDSTONE_WIRE) {
            all.add(at);
        }
    }

    private Container box(BlockPos at) {
        BlockState state = level.getBlockState(at);
        if (state.getBlock() instanceof ChestBlock chest) {
            return ChestBlock.getContainer(chest, state, level, at, true);
        }
        return level.getBlockEntity(at) instanceof Container box ? box : null;
    }

    @Override
    public int goods(int x, int y, int z, String stack, int count) {
        Container box = box(new BlockPos(x, y, z));
        if (box == null) {
            return 0;
        }
        ItemStack sample;
        try {
            sample = ItemStack.CODEC.parse(level.registryAccess().createSerializationContext(NbtOps.INSTANCE), unpack(Base64.getDecoder().decode(stack)))
                    .result().orElse(ItemStack.EMPTY);
        } catch (IOException broken) {
            throw new IllegalArgumentException(broken);
        }
        if (sample.isEmpty()) {
            return 0;
        }
        int left = Math.abs(count);
        for (boolean same : count > 0 ? new boolean[] {true, false} : new boolean[] {true}) {
            for (int slot = 0; slot < box.getContainerSize() && left > 0; slot++) {
                ItemStack now = box.getItem(slot);
                boolean match = ItemStack.isSameItemSameComponents(now, sample);
                if (count < 0) {
                    if (match) {
                        int some = Math.min(left, now.getCount());
                        box.setItem(slot, now.getCount() == some ? ItemStack.EMPTY : now.copyWithCount(now.getCount() - some));
                        left -= some;
                    }
                } else if (same ? match : now.isEmpty() && box.canPlaceItem(slot, sample)) {
                    int held = same ? now.getCount() : 0;
                    int some = Math.min(left, Math.min(box.getMaxStackSize(), sample.getMaxStackSize()) - held);
                    if (some > 0) {
                        box.setItem(slot, sample.copyWithCount(held + some));
                        left -= some;
                    }
                }
            }
        }
        box.setChanged();
        return Math.abs(count) - left;
    }
}
