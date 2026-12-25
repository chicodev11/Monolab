package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stat;
import net.minecraft.stats.Stats;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.state.BlockState;

final class ModRules {
    private static final Set<String> EVENTS = Set.of("join", "first_join", "quit", "chat", "death", "respawn", "break", "place", "world_change",
            "command", "timer", "schedule", "click", "kill", "hurt", "eat", "craft", "fish", "sneak", "drop", "pickup", "level_up", "gamemode",
            "server_start");
    private static final Set<String> ALONE = Set.of("timer", "schedule", "server_start");
    private static final int MOST_TRACES = 20;

    private record Seen(String world, String mode, int level, boolean sneaking, boolean dead) {}

    private final MinecraftServer server;
    private final Studio studio;
    private final ModActions actions;
    private final Consumer<String> traces;
    private final BiConsumer<String, Throwable> warn;
    private final Map<UUID, Seen> seen = new HashMap<>();
    private final Map<String, Long> cooldowns = new HashMap<>();
    private final Map<String, Integer> timers = new HashMap<>();
    private Map<String, List<Studio.Resource>> byEvent = Map.of();
    private String lastMinute = LocalTime.now().withSecond(0).withNano(0).toString();
    private int traced;

    ModRules(MinecraftServer server, Studio studio, ModActions actions, Consumer<String> traces, BiConsumer<String, Throwable> warn) {
        this.server = server;
        this.studio = studio;
        this.actions = actions;
        this.traces = traces;
        this.warn = warn;
    }

    void apply(List<Studio.Resource> resources) {
        Map<String, List<Studio.Resource>> next = new HashMap<>();
        for (Studio.Resource one : resources) {
            String problem = problem(one.data());
            if (problem != null) {
                studio.problem("rule", one.id(), problem);
                continue;
            }
            next.computeIfAbsent(event(one), key -> new ArrayList<>()).add(one);
        }
        byEvent = next;
        timers.keySet().removeIf(id -> resources.stream().noneMatch(one -> one.id().equals(id)));
    }

    private static Map<String, Object> when(Studio.Resource rule) {
        return StudioData.object(rule.data(), "when");
    }

    private static String event(Studio.Resource rule) {
        return StudioData.text(when(rule), "event", "");
    }

    private String problem(Map<String, Object> data) {
        Map<String, Object> when = StudioData.object(data, "when");
        String event = StudioData.text(when, "event", "");
        if (!EVENTS.contains(event)) {
            return "Fabric and NeoForge servers can't watch for \"" + event + "\" yet.";
        }
        if (event.equals("schedule") && StudioData.lines(when, "at").stream().noneMatch(one -> one.matches("([01]\\d|2[0-3]):[0-5]\\d"))) {
            return "\"when.at\" needs times like 08:00.";
        }
        String wrong = ModActions.checks(data.get("if"));
        wrong = wrong != null ? wrong : ModActions.problem(data.get("then"), studio);
        return wrong != null ? wrong : ModActions.problem(data.get("else"), studio);
    }

    boolean has(String event) {
        return byEvent.containsKey(event);
    }

    boolean fire(String event, ServerPlayer player, Map<String, String> extra) {
        List<Studio.Resource> rules = byEvent.get(event);
        return rules != null && actions.cancelled(() -> {
            for (Studio.Resource rule : rules) {
                if (matches(event, when(rule), extra)) {
                    run(rule, event, player, extra, true);
                }
            }
        });
    }

    private Map<String, Object> run(Studio.Resource rule, String event, ServerPlayer player, Map<String, String> extra, boolean limited) {
        Map<String, Object> data = rule.data();
        int cooldown = limited ? StudioData.number(data, "cooldownSeconds", 0, 0, 24 * 60 * 60) : 0;
        if (cooldown > 0) {
            long now = System.currentTimeMillis();
            cooldowns.values().removeIf(until -> until <= now);
            if (cooldowns.putIfAbsent(rule.id() + "/" + (player == null ? "-" : player.getUUID()), now + cooldown * 1000L) != null) {
                return Map.of();
            }
        }
        boolean passed = false;
        List<String> ran;
        try {
            ModActions.Run run = new ModActions.Run(player, extra);
            passed = actions.test(data.get("if"), run);
            ran = actions.run(passed ? data.get("then") : data.get("else"), run);
        } catch (RuntimeException error) {
            warn.accept("The studio rule " + rule.id() + " failed", error);
            ran = List.of("error: " + error.getMessage());
        }
        if (traced++ < MOST_TRACES) {
            traces.accept(new Json().put("type", "trace").put("rule", rule.id()).put("event", event)
                    .put("player", player == null ? "" : player.getScoreboardName()).put("passed", passed).put("ran", ran)
                    .put("at", System.currentTimeMillis()).end());
        }
        return Map.of("passed", passed, "ran", ran);
    }

    private static String clean(String name) {
        String out = name.trim().toLowerCase(Locale.ROOT);
        return out.startsWith("minecraft:") ? out.substring(10) : out;
    }

    private static boolean listed(Map<String, Object> when, String key, String value) {
        List<String> wanted = StudioData.filled(when, key);
        return wanted.isEmpty() || wanted.stream().anyMatch(one -> clean(one).equals(clean(value)));
    }

    private static boolean matches(String event, Map<String, Object> when, Map<String, String> extra) {
        return switch (event) {
            case "chat" -> extra.getOrDefault("message", "").toLowerCase(Locale.ROOT).contains(StudioData.text(when, "contains", "").toLowerCase(Locale.ROOT));
            case "break", "place" -> listed(when, "blocks", extra.getOrDefault("block", ""));
            case "world_change" -> {
                String to = StudioData.text(when, "world", "");
                yield to.isBlank() || to.equals(extra.getOrDefault("world", ""));
            }
            case "command" -> {
                String starts = StudioData.text(when, "command", "").trim().toLowerCase(Locale.ROOT);
                yield extra.getOrDefault("command", "").toLowerCase(Locale.ROOT).startsWith(starts.startsWith("/") ? starts.substring(1) : starts);
            }
            case "click" -> {
                String button = StudioData.text(when, "button", "right");
                yield (button.equals("any") || button.equals(extra.getOrDefault("button", ""))) && listed(when, "blocks", extra.getOrDefault("block", "air"));
            }
            case "kill" -> listed(when, "entities", extra.getOrDefault("entity", ""));
            case "eat", "craft", "fish", "drop", "pickup" -> listed(when, "items", extra.getOrDefault("item", ""));
            case "gamemode" -> {
                String mode = StudioData.text(when, "mode", "any");
                yield mode.equals("any") || mode.equals(extra.getOrDefault("gamemode", ""));
            }
            default -> true;
        };
    }

    static Map<String, String> at(String button, BlockState state, BlockPos at) {
        return Map.of("button", button, "block", state == null ? "air" : clean(BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString()),
                "x", at == null ? "" : String.valueOf(at.getX()), "y", at == null ? "" : String.valueOf(at.getY()), "z", at == null ? "" : String.valueOf(at.getZ()));
    }

    void started() {
        actions.later(100, () -> fire("server_start", null, Map.of()));
    }

    void joined(ServerPlayer player, boolean first) {
        actions.later(5, () -> {
            ServerPlayer now = server.getPlayerList().getPlayer(player.getUUID());
            if (now == null) {
                return;
            }
            if (first) {
                fire("first_join", now, Map.of());
            }
            fire("join", now, Map.of());
        });
    }

    void left(ServerPlayer player) {
        seen.remove(player.getUUID());
        fire("quit", player, Map.of("player", player.getScoreboardName()));
    }

    void counted(ServerPlayer player, Stat<?> stat, int amount) {
        if (amount <= 0) {
            return;
        }
        String event = null;
        Map<String, String> extra = Map.of();
        if (stat.getType() == Stats.ENTITY_KILLED && stat.getValue() instanceof EntityType<?> type) {
            event = "kill";
            extra = Map.of("entity", clean(BuiltInRegistries.ENTITY_TYPE.getKey(type).toString()));
        } else if (stat.getValue() instanceof Item item) {
            event = stat.getType() == Stats.ITEM_CRAFTED ? "craft" : stat.getType() == Stats.ITEM_DROPPED ? "drop" : stat.getType() == Stats.ITEM_PICKED_UP ? "pickup"
                    : stat.getType() == Stats.ITEM_USED && new ItemStack(item).has(DataComponents.FOOD) ? "eat" : null;
            extra = Map.of("item", clean(BuiltInRegistries.ITEM.getKey(item).toString()), "amount", String.valueOf(amount));
        } else if (stat.getValue().equals(Stats.FISH_CAUGHT)) {
            event = "fish";
            extra = Map.of("item", "", "amount", String.valueOf(amount));
        } else if (stat.getValue().equals(Stats.DAMAGE_TAKEN) && has("hurt")) {
            String hurt = StudioData.show(Math.round(amount) / 10.0);
            actions.later(1, () -> {
                DamageSource by = player.getLastDamageSource();
                Entity attacker = by == null ? null : by.getEntity();
                fire("hurt", player, Map.of("amount", hurt, "cause", by == null ? "" : by.getMsgId(),
                        "attacker", attacker == null ? "" : clean(BuiltInRegistries.ENTITY_TYPE.getKey(attacker.getType()).toString())));
            });
        }
        if (event != null && has(event)) {
            String what = event;
            Map<String, String> with = extra;
            actions.later(1, () -> fire(what, player, with));
        }
    }

    void tick() {
        if (byEvent.isEmpty()) {
            seen.clear();
            return;
        }
        for (ServerPlayer player : List.copyOf(server.getPlayerList().getPlayers())) {
            Seen now = new Seen(ModParts.worldName(Bridge.levelOf(player)), player.gameMode.getGameModeForPlayer().getName(), player.experienceLevel,
                    player.isShiftKeyDown(), player.isDeadOrDying());
            Seen was = seen.put(player.getUUID(), now);
            if (was == null || was.equals(now)) {
                continue;
            }
            if (was.dead() && !now.dead()) {
                fire("respawn", player, Map.of());
            }
            if (!was.world().equals(now.world())) {
                fire("world_change", player, Map.of("world", now.world()));
            }
            if (!was.mode().equals(now.mode())) {
                fire("gamemode", player, Map.of("gamemode", now.mode()));
            }
            if (now.level() > was.level()) {
                fire("level_up", player, Map.of("level", String.valueOf(now.level())));
            }
            if (now.sneaking() && !was.sneaking()) {
                fire("sneak", player, Map.of());
            }
        }
    }

    void second() {
        traced = 0;
        for (Studio.Resource rule : byEvent.getOrDefault("timer", List.of())) {
            if (timers.merge(rule.id(), 1, Integer::sum) >= StudioData.number(when(rule), "everySeconds", 60, 1, 24 * 60 * 60)) {
                timers.put(rule.id(), 0);
                timed(rule, "timer");
            }
        }
        String minute = LocalTime.now().withSecond(0).withNano(0).toString();
        if (minute.equals(lastMinute)) {
            return;
        }
        lastMinute = minute;
        for (Studio.Resource rule : byEvent.getOrDefault("schedule", List.of())) {
            if (StudioData.lines(when(rule), "at").contains(minute)) {
                timed(rule, "schedule");
            }
        }
    }

    private void timed(Studio.Resource rule, String event) {
        if (Boolean.TRUE.equals(when(rule).get("perPlayer"))) {
            for (ServerPlayer player : List.copyOf(server.getPlayerList().getPlayers())) {
                run(rule, event, player, Map.of(), true);
            }
        } else {
            run(rule, event, null, Map.of(), true);
        }
    }

    void tests(Path live) {
        Path asked = live.resolve("fire.json");
        if (!Files.isRegularFile(asked)) {
            return;
        }
        Map<String, Object> request;
        try {
            request = StudioData.map(MiniJson.parse(Files.readString(asked, StandardCharsets.UTF_8)));
        } catch (IOException | RuntimeException broken) {
            request = Map.of();
        }
        try {
            Files.deleteIfExists(asked);
        } catch (IOException ignored) {
            return;
        }
        Map<String, Object> wanted = request;
        if (!wanted.isEmpty()) {
            server.execute(() -> answer(live, wanted));
        }
    }

    private void answer(Path live, Map<String, Object> request) {
        String event = StudioData.text(request, "event", "").trim();
        String only = StudioData.text(request, "rule", "").trim();
        String name = StudioData.text(request, "player", "").trim();
        Map<String, String> extra = new HashMap<>();
        Map<String, Object> vars = StudioData.object(request, "vars");
        vars.keySet().forEach(key -> extra.put(key, StudioData.scalar(vars, key, "")));
        ServerPlayer player = name.isEmpty() ? null : server.getPlayerList().getPlayerByName(name);
        Json out = new Json().raw("nonce", StudioData.scalar(request, "nonce", "0"));
        if (!EVENTS.contains(event)) {
            out.put("error", "There's no event called " + event + " on this server.");
        } else if (player == null && !name.isEmpty()) {
            out.put("error", name + " isn't online.");
        } else if (player == null && !ALONE.contains(event)) {
            out.put("error", "This event happens to a player. Pick one who is online.");
        } else {
            StringBuilder rows = new StringBuilder("[");
            for (Studio.Resource rule : byEvent.getOrDefault(event, List.of())) {
                if (!only.isBlank() && !only.equals(rule.id())) {
                    continue;
                }
                Json row = new Json().put("rule", rule.id());
                boolean matched = matches(event, when(rule), extra);
                row.put("matched", matched);
                if (matched) {
                    Map<String, Object> ran = run(rule, event, player, extra, false);
                    List<String> steps = new ArrayList<>();
                    if (ran.get("ran") instanceof List<?> list) {
                        list.forEach(step -> steps.add(String.valueOf(step)));
                    }
                    row.put("passed", Boolean.TRUE.equals(ran.get("passed"))).put("ran", steps);
                }
                rows.append(rows.length() > 1 ? "," : "").append(row.end());
            }
            out.raw("runs", rows.append(']').toString());
        }
        try {
            Files.createDirectories(live);
            Path temp = live.resolve("fired.json.tmp");
            Files.writeString(temp, out.end(), StandardCharsets.UTF_8);
            Files.move(temp, live.resolve("fired.json"), StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException failed) {
            warn.accept("Could not answer the app's test event", failed);
        }
    }
}
