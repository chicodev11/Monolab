package cc.mnlab.addon;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.chunk.status.ChunkStatus;
import net.minecraft.world.level.dimension.DimensionType;
import net.minecraft.world.level.storage.LevelResource;

record MojangPregen(MinecraftServer server) implements Pregen.Ground {
    static void register(CommandDispatcher<CommandSourceStack> commands, Supplier<ModParts> parts) {
        commands.register(Commands.literal("monolab")
                .requires(source -> source.getPlayer() == null || Bridge.operator(source.getPlayer()))
                .then(Commands.literal("pregen")
                        .executes(context -> obey(context, parts.get(), "status"))
                        .then(Commands.argument("order", StringArgumentType.greedyString())
                                .executes(context -> obey(context, parts.get(), StringArgumentType.getString(context, "order"))))));
    }

    private static int obey(CommandContext<CommandSourceStack> context, ModParts parts, String order) {
        if (parts == null) {
            return 0;
        }
        if (context.getSource().getPlayer() != null) {
            context.getSource().sendSystemMessage(Component.literal("The answer is in the server console."));
        }
        parts.pregen().obey(order);
        return 1;
    }

    private ServerLevel level(String world) {
        for (ServerLevel level : server.getAllLevels()) {
            if (Bridge.dimensionId(level).equals(world)) {
                return level;
            }
        }
        return null;
    }

    @Override
    public boolean has(String world) {
        return level(world) != null;
    }

    @Override
    public Path regions(String world) {
        ServerLevel level = level(world);
        if (level == null) {
            return null;
        }
        Path folder = DimensionType.getStorageFolder(level.dimension(), server.getWorldPath(LevelResource.ROOT)).resolve("region");
        return Files.isDirectory(folder) ? folder : null;
    }

    @Override
    public void make(String world, int x, int z, Runnable done) {
        ServerLevel level = level(world);
        if (level == null) {
            done.run();
            return;
        }
        ChunkPos at = new ChunkPos(x, z);
        CompletableFuture.runAsync(() -> Bridge.keep(level, at, true), server)
                .thenComposeAsync(held -> level.getChunkSource().getChunkFuture(x, z, ChunkStatus.FULL, true))
                .whenComplete((chunk, failed) -> server.execute(() -> {
                    Bridge.keep(level, at, false);
                    done.run();
                }));
    }

    @Override
    public int loaded(String world) {
        ServerLevel level = level(world);
        return level == null ? 0 : level.getChunkSource().getLoadedChunksCount();
    }

    @Override
    public int players() {
        return server.getPlayerList().getPlayerCount();
    }

    @Override
    public double mspt() {
        return server.getAverageTickTimeNanos() / 1_000_000.0;
    }
}
