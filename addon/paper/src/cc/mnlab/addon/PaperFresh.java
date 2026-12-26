package cc.mnlab.addon;

import java.util.HashMap;
import java.util.Map;
import java.util.function.Consumer;
import org.bukkit.Bukkit;
import org.bukkit.ChunkSnapshot;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.block.data.BlockData;
import org.bukkit.plugin.Plugin;

record PaperFresh(Plugin plugin, SectionWatch sections) implements FreshChunks.Source {
    @Override
    public void sight(String world, FreshChunks.Spot from, FreshChunks.Spot to) {
        sections.look(world, from, to);
    }

    @Override
    public void take(String key, int x, int z, boolean changed, Consumer<FreshChunks.Shot> then) {
        NamespacedKey name = NamespacedKey.fromString(key);
        World world = name == null ? null : Bukkit.getWorld(name);
        if (world == null || !world.isChunkLoaded(x, z)) {
            then.accept(null);
            return;
        }
        Bukkit.getRegionScheduler().execute(plugin, world, x, z, () -> {
            if (!world.isChunkLoaded(x, z) || (changed && !unsaved(world, x, z))) {
                then.accept(null);
                return;
            }
            boolean sky = world.getEnvironment() == World.Environment.NORMAL;
            then.accept(new Shot(world.getChunkAt(x, z).getChunkSnapshot(false, true, false), world.getMinHeight(), world.getMaxHeight(), sky, new HashMap<>()));
        });
    }

    private static boolean unsaved(World world, int x, int z) {
        try {
            Object level = world.getClass().getMethod("getHandle").invoke(world);
            Object chunk = level.getClass().getMethod("getChunkIfLoaded", int.class, int.class).invoke(level, x, z);
            return chunk == null || (boolean) chunk.getClass().getMethod("isUnsaved").invoke(chunk);
        } catch (ReflectiveOperationException | RuntimeException unknown) {
            return true;
        }
    }

    private record Shot(ChunkSnapshot chunk, int bottom, int top, boolean sky, Map<BlockData, String> names) implements FreshChunks.Shot {
        @Override
        public int lowest() {
            return bottom >> 4;
        }

        @Override
        public int count() {
            return (top - bottom) >> 4;
        }

        @Override
        public String[] states(int section) {
            if (chunk.isSectionEmpty(section)) {
                return null;
            }
            String[] out = new String[4096];
            int base = bottom + section * 16;
            for (int at = 0; at < 4096; at++) {
                out[at] = names.computeIfAbsent(chunk.getBlockData(at & 15, base + (at >> 8), at >> 4 & 15), BlockData::getAsString);
            }
            return out;
        }

        @Override
        public String[] biomes(int section) {
            String[] out = new String[64];
            int base = bottom + section * 16;
            for (int at = 0; at < 64; at++) {
                out[at] = chunk.getBiome((at & 3) * 4, base + (at >> 4) * 4, (at >> 2 & 3) * 4).getKey().toString();
            }
            return out;
        }

        @Override
        public byte[] light(int section, boolean fromSky) {
            if (fromSky && !sky) {
                return null;
            }
            byte[] out = new byte[2048];
            int base = bottom + section * 16;
            for (int at = 0; at < 4096; at++) {
                int y = base + (at >> 8);
                int one = fromSky ? chunk.getBlockSkyLight(at & 15, y, at >> 4 & 15) : chunk.getBlockEmittedLight(at & 15, y, at >> 4 & 15);
                out[at >> 1] |= (byte) (one << (at & 1) * 4);
            }
            return out;
        }
    }
}
