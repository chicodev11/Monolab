package cc.mnlab.addon;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;

final class ModCommands {
    private static final Pattern NAME = Pattern.compile("[a-z0-9_-]{1,32}");

    private final MinecraftServer server;
    private final Studio studio;
    private final ModText text;
    private final ModActions actions;
    private final Map<String, Long> cooldowns = new HashMap<>();
    private final Set<String> planted = new HashSet<>();
    private List<Studio.Resource> commands = List.of();
    private Map<String, Studio.Resource> live = Map.of();
    private CommandDispatcher<CommandSourceStack> known;

    ModCommands(MinecraftServer server, Studio studio, ModText text, ModActions actions) {
        this.server = server;
        this.studio = studio;
        this.text = text;
        this.actions = actions;
    }

    void apply(List<Studio.Resource> resources) {
        commands = resources;
        plant();
    }

    void tick() {
        if (known != null && known != server.getCommands().getDispatcher()) {
            plant();
        }
    }

    void stop() {
        live = Map.of();
        commands = List.of();
    }

    private void plant() {
        CommandDispatcher<CommandSourceStack> now = server.getCommands().getDispatcher();
        if (known != now) {
            planted.clear();
            known = now;
        }
        Map<String, Studio.Resource> next = new HashMap<>();
        for (Studio.Resource one : commands) {
            String name = StudioData.text(one.data(), "name", one.id()).toLowerCase(Locale.ROOT).trim();
            String wrong = NAME.matcher(name).matches() ? ModActions.problem(one.data().get("actions"), studio)
                    : "The command name may only use a-z, 0-9, - and _ (up to 32).";
            if (wrong != null) {
                studio.problem("command", one.id(), wrong);
                continue;
            }
            if (!free(now, next, name)) {
                studio.problem("command", one.id(), "Another mod already has /" + name + ", so it works as /monolab:" + name + ".");
                name = "monolab:" + name;
            }
            next.put(name, one);
            for (String alias : StudioData.filled(one.data(), "aliases")) {
                String clean = alias.toLowerCase(Locale.ROOT).trim();
                if (NAME.matcher(clean).matches() && free(now, next, clean)) {
                    next.put(clean, one);
                }
            }
        }
        live = next;
        for (String name : next.keySet()) {
            if (planted.add(name)) {
                now.register(Commands.literal(name).requires(source -> live.containsKey(name))
                        .executes(context -> run(context, name, ""))
                        .then(Commands.argument("args", StringArgumentType.greedyString())
                                .executes(context -> run(context, name, StringArgumentType.getString(context, "args")))));
            }
        }
        for (ServerPlayer player : server.getPlayerList().getPlayers()) {
            server.getCommands().sendCommands(player);
        }
    }

    private boolean free(CommandDispatcher<CommandSourceStack> now, Map<String, Studio.Resource> next, String name) {
        return !next.containsKey(name) && (planted.contains(name) || now.getRoot().getChild(name) == null);
    }

    private int run(CommandContext<CommandSourceStack> context, String name, String line) {
        Studio.Resource one = live.get(name);
        if (one == null) {
            return 0;
        }
        CommandSourceStack source = context.getSource();
        ServerPlayer player = source.getPlayer();
        Map<String, Object> data = one.data();
        if (player == null && !Boolean.TRUE.equals(data.get("console"))) {
            source.sendSystemMessage(Component.literal("Only players can use /" + name + "."));
            return 0;
        }
        if (player != null && !text.allowed(player, StudioData.text(data, "permission", ""))) {
            source.sendSystemMessage(text.render(StudioData.text(data, "permissionMessage", "<red>You can't use this command."), player));
            return 0;
        }
        int cooldown = StudioData.number(data, "cooldownSeconds", 0, 0, 24 * 60 * 60);
        if (player != null && cooldown > 0) {
            long now = System.currentTimeMillis();
            cooldowns.values().removeIf(until -> until <= now);
            String key = one.id() + "/" + player.getUUID();
            Long until = cooldowns.get(key);
            if (until != null) {
                String wait = StudioData.text(data, "cooldownMessage", "<gray>Wait <seconds>s before using this again.");
                source.sendSystemMessage(text.render(wait, player, Map.of("seconds", String.valueOf((until - now + 999) / 1000)), Map.of()));
                return 0;
            }
            cooldowns.put(key, now + cooldown * 1000L);
        }
        Map<String, String> extra = new HashMap<>();
        String[] args = line.isBlank() ? new String[0] : line.trim().split("\\s+");
        for (int at = 0; at < 9; at++) {
            extra.put("arg" + (at + 1), at < args.length ? args[at] : "");
        }
        extra.put("args", String.join(" ", args));
        extra.put("sender", source.getTextName());
        actions.run(data.get("actions"), new ModActions.Run(player, extra));
        return 1;
    }
}
