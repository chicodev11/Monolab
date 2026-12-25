package cc.mnlab.addon;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;

final class MojangReports {
    private MojangReports() {}

    static boolean korean(ServerPlayer player) {
        return player.clientInformation().language().toLowerCase(Locale.ROOT).startsWith("ko");
    }

    static void register(CommandDispatcher<CommandSourceStack> commands, Supplier<ModParts> parts) {
        commands.register(Commands.literal("report")
                .executes(context -> send(context, parts.get(), null, null))
                .then(Commands.argument("player", StringArgumentType.word())
                        .suggests((context, typed) -> {
                            String start = typed.getRemainingLowerCase();
                            for (String name : context.getSource().getOnlinePlayerNames()) {
                                if (name.toLowerCase(Locale.ROOT).startsWith(start) && !name.equals(context.getSource().getTextName())) {
                                    typed.suggest(name);
                                }
                            }
                            return typed.buildFuture();
                        })
                        .executes(context -> send(context, parts.get(), StringArgumentType.getString(context, "player"), null))
                        .then(Commands.argument("reason", StringArgumentType.greedyString())
                                .executes(context -> send(context, parts.get(), StringArgumentType.getString(context, "player"),
                                        StringArgumentType.getString(context, "reason"))))));
    }

    private static int send(CommandContext<CommandSourceStack> context, ModParts parts, String wanted, String why) {
        CommandSourceStack source = context.getSource();
        ServerPlayer player = source.getPlayer();
        if (player == null || parts == null) {
            source.sendSystemMessage(Component.literal("Only players can report."));
            return 0;
        }
        source.sendSystemMessage(Component.literal(parts.reports().report(
                player.getUUID(), player.getScoreboardName(), spot(player), korean(player), wanted, why, name -> find(source.getServer(), name))));
        return 1;
    }

    private static String spot(ServerPlayer player) {
        return ReportBook.spot(Bridge.dimensionId(Bridge.levelOf(player)), player.getBlockX(), player.getBlockY(), player.getBlockZ());
    }

    private static ReportBook.Target find(MinecraftServer server, String name) {
        ServerPlayer here = server.getPlayerList().getPlayerByName(name);
        if (here != null) {
            return new ReportBook.Target(here.getScoreboardName(), here.getUUID(), spot(here));
        }
        try {
            if (MiniJson.parse(Files.readString(Path.of("usercache.json"))) instanceof List<?> all) {
                for (Object one : all) {
                    if (one instanceof Map<?, ?> known && known.get("name") instanceof String seen && seen.equalsIgnoreCase(name)
                            && known.get("uuid") instanceof String uuid) {
                        return new ReportBook.Target(seen, UUID.fromString(uuid), null);
                    }
                }
            }
        } catch (IOException | RuntimeException unknown) {
            return null;
        }
        return null;
    }
}
