package cc.mnlab.addon;

import java.util.IdentityHashMap;
import java.util.List;
import java.util.ArrayList;
import java.util.Map;
import java.util.function.Consumer;
import net.minecraft.core.SectionPos;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.LightLayer;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.DataLayer;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import net.minecraft.world.level.chunk.PalettedContainer;

record MojangFresh(MinecraftServer server) implements FreshChunks.Source {
    @Override
    public void take(String world, int x, int z, boolean changed, Consumer<FreshChunks.Shot> then) {
        server.execute(() -> then.accept(shot(world, x, z, changed)));
    }

    private Shot shot(String world, int x, int z, boolean changed) {
        for (ServerLevel level : server.getAllLevels()) {
            if (!world.equals(Bridge.dimensionId(level))) {
                continue;
            }
            LevelChunk chunk = level.getChunkSource().getChunkNow(x, z);
            if (chunk == null || (changed && !chunk.isUnsaved())) {
                return null;
            }
            int lowest = Bridge.bottom(level) >> 4;
            List<PalettedContainer<BlockState>> states = new ArrayList<>();
            List<String[]> biomes = new ArrayList<>();
            List<byte[]> glow = new ArrayList<>();
            List<byte[]> sky = new ArrayList<>();
            LevelChunkSection[] sections = chunk.getSections();
            for (int at = 0; at < sections.length; at++) {
                states.add(sections[at].hasOnlyAir() ? null : sections[at].getStates().copy());
                String[] names = new String[64];
                for (int cell = 0; cell < 64; cell++) {
                    names[cell] = chunk.getNoiseBiome(x * 4 + (cell & 3), (lowest + at) * 4 + (cell >> 4), z * 4 + (cell >> 2 & 3)).getRegisteredName();
                }
                biomes.add(names);
                SectionPos spot = SectionPos.of(x, lowest + at, z);
                glow.add(bytes(level.getLightEngine().getLayerListener(LightLayer.BLOCK).getDataLayerData(spot)));
                sky.add(bytes(level.getLightEngine().getLayerListener(LightLayer.SKY).getDataLayerData(spot)));
            }
            return new Shot(lowest, states, biomes, glow, sky, new IdentityHashMap<>());
        }
        return null;
    }

    private static byte[] bytes(DataLayer layer) {
        return layer == null || layer.isEmpty() ? null : layer.getData().clone();
    }

    private record Shot(
            int lowest,
            List<PalettedContainer<BlockState>> all,
            List<String[]> kinds,
            List<byte[]> glow,
            List<byte[]> sky,
            Map<BlockState, String> names) implements FreshChunks.Shot {
        @Override
        public int count() {
            return all.size();
        }

        @Override
        public String[] states(int section) {
            PalettedContainer<BlockState> from = all.get(section);
            if (from == null) {
                return null;
            }
            String[] out = new String[4096];
            for (int at = 0; at < 4096; at++) {
                out[at] = names.computeIfAbsent(from.get(at & 15, at >> 8, at >> 4 & 15), MojangLand::name);
            }
            return out;
        }

        @Override
        public String[] biomes(int section) {
            return kinds.get(section);
        }

        @Override
        public byte[] light(int section, boolean fromSky) {
            return (fromSky ? sky : glow).get(section);
        }
    }
}
