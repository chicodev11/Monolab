package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.regex.Pattern;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.game.ClientboundSetSubtitleTextPacket;
import net.minecraft.network.protocol.game.ClientboundSetTitleTextPacket;
import net.minecraft.network.protocol.game.ClientboundSetTitlesAnimationPacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.BossEvent;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.GameType;

final class ModActions {
    record Run(UUID id, String name, Map<String, String> extra) {
        Run(ServerPlayer player, Map<String, String> extra) {
            this(player == null ? null : player.getUUID(), player == null ? "" : player.getScoreboardName(), extra);
        }

        private Run with(String key, String value) {
            Map<String, String> more = new HashMap<>(extra);
            more.put(key, value);
            return new Run(id, name, more);
        }
    }

    private static final class Later {
        int left;
        final Runnable work;

        Later(int left, Runnable work) {
            this.left = left;
            this.work = work;
        }
    }

    private static final Set<String> STEPS = Set.of("message", "broadcast", "title", "actionbar", "sound", "command", "teleport", "give", "close",
            "set", "wait", "if", "repeat", "each_player", "cancel", "stop", "take", "xp", "gamemode", "kick", "food", "health", "bossbar", "damage",
            "heal", "potion", "launch", "particle", "summon", "function", "block", "fill");
    private static final Set<String> CHECKS = Set.of("permission", "world", "variable", "chance", "online", "holding", "has_item", "gamemode",
            "health", "level", "sneaking", "time", "weather", "group");
    private static final Pattern NAME = Pattern.compile("[a-z0-9_./:-]{1,128}");
    private static final Pattern BLOCK = Pattern.compile("[a-z0-9_./:-]{1,128}(\\[[a-z0-9_=,-]{0,256}])?");
    private static final String ROUND = "\0round";
    private static final int MOST_STEPS = 200;
    private static final int MOST_RUN = 2000;
    private static final int MOST_WAIT = 20 * 60 * 10;
    private static final int MOST_DEPTH = 8;

    private final MinecraftServer server;
    private final ModText text;
    private final StudioVars vars;
    private final BiConsumer<String, Throwable> warn;
    private final Random random = new Random();
    private final List<Later> later = new ArrayList<>();
    private final Map<UUID, ServerBossEvent> bars = new HashMap<>();
    private Map<String, Map<String, Object>> functions = Map.of();
    private boolean[] cancel;
    private boolean busy;

    ModActions(MinecraftServer server, ModText text, StudioVars vars, BiConsumer<String, Throwable> warn) {
        this.server = server;
        this.text = text;
        this.vars = vars;
        this.warn = warn;
    }

    boolean busy() {
        return busy;
    }

    void functions(List<Studio.Resource> resources, Studio studio) {
        Map<String, Map<String, Object>> next = new HashMap<>();
        for (Studio.Resource one : resources) {
            Object steps = one.data().get("actions");
            String wrong = steps instanceof List<?> list && !list.isEmpty() ? problem(steps, studio) : "A function needs \"actions\": the steps it runs.";
            if (wrong != null) {
                studio.problem("function", one.id(), wrong);
            }
            next.put(one.id(), one.data());
        }
        functions = next;
    }

    static String problem(Object actions, Studio studio) {
        if (actions == null) {
            return null;
        }
        if (!(actions instanceof List<?> list)) {
            return "Actions must be a list.";
        }
        for (Object raw : list) {
            Map<String, Object> one = StudioData.map(raw);
            String type = StudioData.text(one, "type", "");
            if (type.isEmpty()) {
                return "Every action needs a \"type\".";
            }
            if (!STEPS.contains(type)) {
                return "Fabric and NeoForge servers can't run the step \"" + type + "\" yet.";
            }
            if (StudioData.text(one, "item", "").startsWith("studio:")) {
                return "Fabric and NeoForge servers don't have studio items yet.";
            }
            if (type.equals("function") && !studio.has("function", StudioData.text(one, "function", "").trim())) {
                return "There is no function called " + StudioData.text(one, "function", "").trim() + ".";
            }
            String inside = type.equals("if") ? checks(one.get("if")) : null;
            for (String key : List.of("then", "else", "actions")) {
                inside = inside != null ? inside : problem(one.get(key), studio);
            }
            if (inside != null) {
                return inside;
            }
        }
        return null;
    }

    static String checks(Object conditions) {
        if (conditions instanceof List<?> list) {
            for (Object raw : list) {
                String type = StudioData.text(StudioData.map(raw), "type", "");
                if (!CHECKS.contains(type)) {
                    return "Fabric and NeoForge servers can't check \"" + type + "\" yet.";
                }
            }
        }
        return null;
    }

    void tick() {
        List<Runnable> due = new ArrayList<>();
        for (Iterator<Later> all = later.iterator(); all.hasNext(); ) {
            Later one = all.next();
            if (--one.left <= 0) {
                all.remove();
                due.add(one.work);
            }
        }
        for (Runnable one : due) {
            try {
                one.run();
            } catch (RuntimeException error) {
                warn.accept("A studio step failed after waiting", error);
            }
        }
    }

    void later(int ticks, Runnable work) {
        later.add(new Later(ticks, work));
    }

    void left(ServerPlayer player) {
        bars.remove(player.getUUID());
    }

    void stop() {
        later.clear();
        bars.values().forEach(ServerBossEvent::removeAllPlayers);
        bars.clear();
    }

    ServerPlayer player(Run run) {
        return run.id() == null ? null : server.getPlayerList().getPlayer(run.id());
    }

    private String plain(String given, Run run) {
        return text.plain(given, player(run), run.extra());
    }

    private Component render(Map<String, Object> one, String key, Run run) {
        return text.render(StudioData.text(one, key, ""), player(run), run.extra(), Map.of());
    }

    boolean cancelled(Runnable work) {
        boolean[] mine = {false};
        boolean[] before = cancel;
        cancel = mine;
        try {
            work.run();
        } finally {
            cancel = before;
        }
        return mine[0];
    }

    boolean test(Object conditions, Run run) {
        if (conditions instanceof List<?> list) {
            for (Object raw : list) {
                Map<String, Object> one = StudioData.map(raw);
                if (check(one, run) == Boolean.TRUE.equals(one.get("negate"))) {
                    return false;
                }
            }
        }
        return true;
    }

    private boolean check(Map<String, Object> one, Run run) {
        ServerPlayer player = player(run);
        String type = StudioData.text(one, "type", "");
        String op = StudioData.text(one, "op", type.equals("variable") ? "=" : ">=");
        ServerLevel level = player == null ? server.overworld() : Bridge.levelOf(player);
        return switch (type) {
            case "variable" -> StudioData.compare(vars.get(StudioData.text(one, "variable", ""), StudioData.text(one, "scope", "player"), run.id()),
                    op, plain(StudioData.scalar(one, "value", ""), run));
            case "chance" -> random.nextDouble() * 100 < StudioData.decimal(one.get("percent"), 50);
            case "online" -> StudioData.compare((double) server.getPlayerList().getPlayers().size(), op, StudioData.scalar(one, "value", "1"));
            case "time" -> {
                long time = Math.floorMod(Bridge.timeOf(level), 24000L);
                yield "night".equals(StudioData.text(one, "is", "day")) == (time >= 12300 && time < 23850);
            }
            case "weather" -> StudioData.text(one, "is", "clear").equals(level.isThundering() ? "thunder" : level.isRaining() ? "rain" : "clear");
            default -> player != null && switch (type) {
                case "permission" -> text.allowed(player, StudioData.text(one, "permission", ""));
                case "group" -> !StudioData.text(one, "group", "").isBlank()
                        && text.allowed(player, "group." + StudioData.text(one, "group", "").trim().toLowerCase(Locale.ROOT));
                case "world" -> {
                    List<String> worlds = StudioData.filled(one, "worlds");
                    yield worlds.isEmpty() || worlds.stream().anyMatch(name -> ModText.named(level, name));
                }
                case "holding" -> {
                    String wanted = StudioData.text(one, "item", "");
                    ItemStack hand = player.getMainHandItem();
                    yield wanted.isBlank() ? !hand.isEmpty() : matches(hand, wanted);
                }
                case "has_item" -> count(player, StudioData.text(one, "item", "")) >= StudioData.number(one, "amount", 1, 1, 64 * 36);
                case "gamemode" -> {
                    List<String> modes = StudioData.filled(one, "modes");
                    yield modes.isEmpty() || modes.contains(player.gameMode.getGameModeForPlayer().getName());
                }
                case "health" -> StudioData.compare((double) player.getHealth(), op, StudioData.scalar(one, "value", "10"));
                case "level" -> StudioData.compare((double) player.experienceLevel, op, StudioData.scalar(one, "value", "10"));
                case "sneaking" -> player.isShiftKeyDown();
                default -> true;
            };
        };
    }

    static String full(String name) {
        String clean = name.trim().toLowerCase(Locale.ROOT);
        return clean.contains(":") ? clean : "minecraft:" + clean;
    }

    static String itemName(ItemStack stack) {
        String id = BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
        return id.startsWith("minecraft:") ? id.substring(10) : id;
    }

    private static boolean matches(ItemStack stack, String wanted) {
        return !stack.isEmpty() && full(itemName(stack)).equals(full(wanted));
    }

    private static int count(ServerPlayer player, String wanted) {
        Inventory bag = player.getInventory();
        int out = 0;
        for (int at = 0; at < bag.getContainerSize(); at++) {
            out += matches(bag.getItem(at), wanted) ? bag.getItem(at).getCount() : 0;
        }
        return out;
    }

    private static void take(ServerPlayer player, String wanted, int amount) {
        Inventory bag = player.getInventory();
        for (int at = 0; at < bag.getContainerSize() && amount > 0; at++) {
            if (matches(bag.getItem(at), wanted)) {
                amount -= bag.removeItem(at, amount).getCount();
            }
        }
    }

    List<String> run(Object actions, Run run) {
        List<Map<String, Object>> steps = branch(actions);
        List<String> started = new ArrayList<>();
        for (Map<String, Object> one : steps) {
            started.add(StudioData.text(one, "type", "?"));
        }
        continueAt(steps, 0, run, 0);
        return started;
    }

    private List<Map<String, Object>> branch(Object actions) {
        List<Map<String, Object>> out = new ArrayList<>();
        expand(actions, out, 0);
        return out;
    }

    private void expand(Object actions, List<Map<String, Object>> out, int depth) {
        if (!(actions instanceof List<?> list)) {
            return;
        }
        for (Object raw : list) {
            if (out.size() >= MOST_STEPS) {
                return;
            }
            Map<String, Object> step = StudioData.map(raw);
            if (!"function".equals(step.get("type"))) {
                out.add(step);
            } else if (depth < MOST_DEPTH) {
                expand(functions.getOrDefault(StudioData.text(step, "function", "").trim(), Map.of()).get("actions"), out, depth + 1);
            }
        }
    }

    private void continueAt(List<Map<String, Object>> steps, int from, Run run, int waited) {
        for (int at = from; at < steps.size(); at++) {
            Map<String, Object> one = steps.get(at);
            String type = StudioData.text(one, "type", "");
            switch (type) {
                case "if", "repeat" -> {
                    List<Map<String, Object>> next = new ArrayList<>();
                    if (type.equals("if")) {
                        next.addAll(branch(test(one.get("if"), run) ? one.get("then") : one.get("else")));
                    } else {
                        List<Map<String, Object>> body = branch(one.get("actions"));
                        int times = body.isEmpty() ? 0 : StudioData.number(one, "times", 3, 0, 100);
                        for (int round = 1; round <= times && next.size() <= MOST_RUN; round++) {
                            next.add(Map.of("type", ROUND, "index", String.valueOf(round)));
                            next.addAll(body);
                        }
                        if (times > 0) {
                            next.add(Map.of("type", ROUND, "index", run.extra().getOrDefault("index", "")));
                        }
                    }
                    next.addAll(steps.subList(at + 1, steps.size()));
                    continueAt(next.size() > MOST_RUN ? next.subList(0, MOST_RUN) : next, 0, run, waited);
                    return;
                }
                case ROUND -> run = run.with("index", StudioData.text(one, "index", ""));
                case "stop" -> {
                    return;
                }
                case "cancel" -> {
                    if (cancel != null) {
                        cancel[0] = true;
                    }
                }
                case "each_player" -> {
                    for (ServerPlayer each : List.copyOf(server.getPlayerList().getPlayers())) {
                        run(one.get("actions"), new Run(each, run.extra()));
                    }
                }
                case "wait" -> {
                    int ticks = (int) Math.max(1, StudioData.decimal(one.get("ticks"), 20));
                    if (waited + ticks > MOST_WAIT) {
                        return;
                    }
                    int next = at + 1;
                    Run rest = run;
                    later(ticks, () -> {
                        if (rest.id() == null || player(rest) != null) {
                            continueAt(steps, next, rest, waited + ticks);
                        }
                    });
                    return;
                }
                default -> {
                    try {
                        step(type, one, run);
                    } catch (RuntimeException error) {
                        warn.accept("A studio action failed: " + type, error);
                    }
                }
            }
        }
    }

    private void quietly(String line) {
        boolean before = busy;
        busy = true;
        try {
            server.getCommands().performPrefixedCommand(server.createCommandSourceStack().withSuppressedOutput(), line);
        } finally {
            busy = before;
        }
    }

    private static String number(double value) {
        return String.format(Locale.ROOT, "%.3f", value);
    }

    private static String in(ServerLevel level) {
        return "execute in " + Bridge.dimensionId(level) + " run ";
    }

    private static String clean(String name, Pattern shape) {
        String out = name.trim().toLowerCase(Locale.ROOT);
        return shape.matcher(out).matches() ? out : null;
    }

    private int axis(Map<String, Object> one, String key, double base, Run run) {
        String given = plain(StudioData.scalar(one, key, "~"), run).trim();
        boolean near = given.startsWith("~");
        Double read = StudioData.parse(near ? given.substring(1) : given);
        return (int) Math.floor(near ? Math.floor(base) + (read == null ? 0 : read) : read == null ? base : read);
    }

    private String spot(Map<String, Object> one, String suffix, ServerPlayer player, Run run) {
        return axis(one, "x" + suffix, player == null ? 0 : player.getX(), run) + " " + axis(one, "y" + suffix, player == null ? 64 : player.getY(), run)
                + " " + axis(one, "z" + suffix, player == null ? 0 : player.getZ(), run);
    }

    private void step(String type, Map<String, Object> one, Run run) {
        ServerPlayer player = player(run);
        String world = plain(StudioData.text(one, "world", ""), run).trim();
        ServerLevel level = !world.isEmpty() ? text.level(world) : player == null ? server.overworld() : Bridge.levelOf(player);
        switch (type) {
            case "broadcast" -> {
                Component said = render(one, "text", run);
                server.sendSystemMessage(said);
                server.getPlayerList().getPlayers().forEach(each -> each.sendSystemMessage(said));
            }
            case "command" -> command(one, player, run);
            case "set" -> vars.change(StudioData.text(one, "variable", ""), StudioData.text(one, "scope", "player"), run.id(),
                    StudioData.text(one, "op", "set"), plain(StudioData.scalar(one, "value", ""), run));
            case "block", "fill" -> {
                String block = clean(plain(StudioData.text(one, "block", type.equals("block") ? "stone" : "air"), run), BLOCK);
                if (block != null && level != null) {
                    quietly(in(level) + (type.equals("block") ? "setblock " + spot(one, "", player, run)
                            : "fill " + spot(one, "1", player, run) + " " + spot(one, "2", player, run)) + " " + block);
                }
            }
            default -> {
                if (player != null) {
                    own(type, one, player, level, run);
                }
            }
        }
    }

    private void command(Map<String, Object> one, ServerPlayer player, Run run) {
        String line = plain(StudioData.text(one, "command", ""), run).trim();
        line = line.startsWith("/") ? line.substring(1) : line;
        if (line.isBlank() || line.indexOf('\n') >= 0 || line.indexOf('\r') >= 0) {
            return;
        }
        boolean before = busy;
        busy = true;
        try {
            boolean own = "player".equals(StudioData.text(one, "as", "console")) && player != null;
            server.getCommands().performPrefixedCommand(own ? player.createCommandSourceStack() : server.createCommandSourceStack(), line);
        } finally {
            busy = before;
        }
    }

    private void own(String type, Map<String, Object> one, ServerPlayer player, ServerLevel level, Run run) {
        String name = player.getScoreboardName();
        switch (type) {
            case "message" -> player.sendSystemMessage(render(one, "text", run));
            case "actionbar" -> player.sendSystemMessage(render(one, "text", run), true);
            case "title" -> {
                player.connection.send(new ClientboundSetTitlesAnimationPacket(5, StudioData.number(one, "stayTicks", 60, 10, 20 * 30), 5));
                player.connection.send(new ClientboundSetSubtitleTextPacket(render(one, "subtitle", run)));
                player.connection.send(new ClientboundSetTitleTextPacket(render(one, "title", run)));
            }
            case "sound" -> {
                String sound = clean(StudioData.text(one, "sound", "entity.experience_orb.pickup"), NAME);
                if (sound != null) {
                    quietly(in(Bridge.levelOf(player)) + "playsound " + sound + " master " + name + " " + number(player.getX()) + " " + number(player.getY()) + " "
                            + number(player.getZ()) + " " + number(StudioData.decimal(one.get("volume"), 1)) + " " + number(StudioData.decimal(one.get("pitch"), 1)));
                }
            }
            case "teleport" -> {
                if (level != null) {
                    quietly(in(level) + "tp " + name + " " + number(StudioData.decimal(one.get("x"), 0)) + " " + number(StudioData.decimal(one.get("y"), 64)) + " "
                            + number(StudioData.decimal(one.get("z"), 0)) + " " + number(StudioData.decimal(one.get("yaw"), 0)) + " " + number(StudioData.decimal(one.get("pitch"), 0)));
                }
            }
            case "give" -> {
                String item = clean(StudioData.text(one, "item", ""), NAME);
                if (item != null) {
                    quietly("give " + name + " " + item + " " + StudioData.number(one, "amount", 1, 1, 64 * 36));
                }
            }
            case "take" -> take(player, StudioData.text(one, "item", ""), StudioData.number(one, "amount", 1, 1, 64 * 36));
            case "close" -> player.closeContainer();
            case "xp" -> xp(one, player);
            case "gamemode" -> {
                GameType mode = GameType.byName(StudioData.text(one, "mode", "survival").trim().toLowerCase(Locale.ROOT), null);
                if (mode != null) {
                    player.setGameMode(mode);
                }
            }
            case "kick" -> {
                Component why = render(one, "text", run);
                later(1, () -> {
                    ServerPlayer still = player(run);
                    if (still != null) {
                        boolean before = busy;
                        busy = true;
                        still.connection.disconnect(why);
                        busy = before;
                    }
                });
            }
            case "food" -> player.getFoodData().setFoodLevel(StudioData.number(one, "amount", 20, 0, 20));
            case "health" -> player.setHealth((float) Math.max(0, StudioData.decimal(one.get("amount"), 20)));
            case "heal" -> {
                if (!player.isDeadOrDying()) {
                    player.setHealth((float) (player.getHealth() + Math.max(0, StudioData.decimal(one.get("amount"), 4))));
                }
            }
            case "damage" -> quietly("damage " + name + " " + number(Math.max(0, Math.min(2048, StudioData.decimal(one.get("amount"), 4)))));
            case "potion" -> {
                String effect = clean(StudioData.text(one, "effect", "speed"), NAME);
                if (effect != null) {
                    quietly("effect give " + name + " " + effect + " " + StudioData.number(one, "seconds", 5, 1, 60 * 60) + " " + (StudioData.number(one, "level", 1, 1, 256) - 1));
                }
            }
            case "launch" -> {
                double up = Math.max(-4, Math.min(4, StudioData.decimal(one.get("up"), 0.8)));
                double forward = Math.max(-4, Math.min(4, StudioData.decimal(one.get("forward"), 0)));
                double way = Math.toRadians(player.getYRot());
                player.setDeltaMovement(-Math.sin(way) * forward, up, Math.cos(way) * forward);
                Bridge.push(player);
            }
            case "particle" -> {
                String particle = clean(StudioData.text(one, "particle", "flame"), NAME);
                double tall = player.getBbHeight();
                if (particle != null) {
                    quietly(in(Bridge.levelOf(player)) + "particle " + particle + " " + number(player.getX()) + " " + number(player.getY() + tall / 2) + " " + number(player.getZ())
                            + " 0.3 " + number(tall / 3) + " 0.3 0.02 " + StudioData.number(one, "count", 10, 1, 200));
                }
            }
            case "summon" -> {
                String mob = clean(StudioData.text(one, "mob", ""), NAME);
                for (int made = 0; mob != null && made < StudioData.number(one, "count", 1, 1, 20); made++) {
                    quietly(in(Bridge.levelOf(player)) + "summon " + mob + " " + number(player.getX()) + " " + number(player.getY()) + " " + number(player.getZ()));
                }
            }
            case "bossbar" -> bossbar(one, player, run);
            default -> {
            }
        }
    }

    private void xp(Map<String, Object> one, ServerPlayer player) {
        int amount = StudioData.number(one, "amount", 10, 0, 1_000_000);
        boolean levels = Boolean.TRUE.equals(one.get("levels"));
        String op = StudioData.text(one, "op", "give");
        if (op.equals("set")) {
            player.setExperiencePoints(0);
            player.setExperienceLevels(levels ? amount : 0);
            if (!levels) {
                player.giveExperiencePoints(amount);
            }
            return;
        }
        int by = op.equals("take") ? -amount : amount;
        if (levels) {
            player.giveExperienceLevels(by);
        } else {
            player.giveExperiencePoints(by);
        }
    }

    static void paint(ServerBossEvent bar, String color, String style, double progress) {
        bar.setProgress((float) Math.max(0, Math.min(1, progress)));
        bar.setColor(switch (color.trim().toLowerCase(Locale.ROOT)) {
            case "pink" -> BossEvent.BossBarColor.PINK;
            case "blue" -> BossEvent.BossBarColor.BLUE;
            case "red" -> BossEvent.BossBarColor.RED;
            case "green" -> BossEvent.BossBarColor.GREEN;
            case "yellow" -> BossEvent.BossBarColor.YELLOW;
            case "white" -> BossEvent.BossBarColor.WHITE;
            default -> BossEvent.BossBarColor.PURPLE;
        });
        bar.setOverlay(switch (style.trim().toLowerCase(Locale.ROOT)) {
            case "notched_6" -> BossEvent.BossBarOverlay.NOTCHED_6;
            case "notched_10" -> BossEvent.BossBarOverlay.NOTCHED_10;
            case "notched_12" -> BossEvent.BossBarOverlay.NOTCHED_12;
            case "notched_20" -> BossEvent.BossBarOverlay.NOTCHED_20;
            default -> BossEvent.BossBarOverlay.PROGRESS;
        });
    }

    private void bossbar(Map<String, Object> one, ServerPlayer player, Run run) {
        ServerBossEvent was = bars.remove(player.getUUID());
        if (was != null) {
            was.removeAllPlayers();
        }
        if ("hide".equals(StudioData.text(one, "op", "show"))) {
            return;
        }
        ServerBossEvent bar = Bridge.bar(render(one, "text", run));
        paint(bar, StudioData.text(one, "color", "white"), "progress", StudioData.decimal(one.get("progress"), 1));
        bar.addPlayer(player);
        bars.put(player.getUUID(), bar);
        int seconds = StudioData.number(one, "seconds", 10, 0, 24 * 60 * 60);
        if (seconds > 0) {
            later(seconds * 20, () -> {
                if (bars.remove(player.getUUID(), bar)) {
                    bar.removeAllPlayers();
                }
            });
        }
    }
}
