package cc.mnlab.addon;

import java.util.function.BiConsumer;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerChunkEvents;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.ChunkPos;

final class FabricChunks {
    private FabricChunks() {}

    static void listen(BiConsumer<ServerLevel, ChunkPos> load, BiConsumer<ServerLevel, ChunkPos> unload) {
        ServerChunkEvents.CHUNK_LOAD.register((level, chunk, fresh) -> load.accept(level, chunk.getPos()));
        ServerChunkEvents.CHUNK_UNLOAD.register((level, chunk) -> unload.accept(level, chunk.getPos()));
    }
}
