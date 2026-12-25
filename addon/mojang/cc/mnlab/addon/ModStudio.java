package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.function.Function;
import net.minecraft.core.BlockPos;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.contents.TranslatableContents;
import net.minecraft.network.chat.numbers.BlankFormat;
import net.minecraft.network.protocol.game.ClientboundPlayerInfoUpdatePacket;
import net.minecraft.network.protocol.game.ClientboundResetScorePacket;
import net.minecraft.network.protocol.game.ClientboundSetDisplayObjectivePacket;
import net.minecraft.network.protocol.game.ClientboundSetObjectivePacket;
import net.minecraft.network.protocol.game.ClientboundSetScorePacket;
import net.minecraft.network.protocol.game.ClientboundTabListPacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.scores.DisplaySlot;
import net.minecraft.world.scores.Objective;
import net.minecraft.world.scores.criteria.ObjectiveCriteria;

final class ModStudio {
    private static final int LOOK_EVERY = 10;
    private static final String BOARD = "monolab";

    private static final class Shown {
        long boardAt = Long.MIN_VALUE / 2;
        long tabAt = Long.MIN_VALUE / 2;
        long barAt = Long.MIN_VALUE / 2;
        Component title;
        final List<Component> lines = new ArrayList<>();
        boolean tab;
        Component name;
        ServerBossEvent bar;
    }

    private static final class JoinWait {
        final String id;
        final UUID player;
        int left;

        JoinWait(String id, UUID player, int left) {
            this.id = id;
            this.player = player;
            this.left = left;
        }
    }

    private final MinecraftServer server;
    private final Path root;
    private final BiConsumer<String, Throwable> warn;
    private final Studio studio;
    private final StudioLive live;
    private final StudioVars vars;
    private final ModText text;
    private final ModActions actions;
    private final ModCommands commands;
    private final ModRules rules;
    private final Map<UUID, Shown> shown = new HashMap<>();
    private final Map<UUID, ServerPlayer> here = new HashMap<>();
    private final Map<String, int[]> announceState = new HashMap<>();
    private final Set<String> announceStarted = new HashSet<>();
    private final List<JoinWait> announceJoins = new ArrayList<>();
    private final Map<UUID, Long> clickedAt = new HashMap<>();
    private final Random random = new Random();
    private List<Studio.Resource> scoreboards = List.of();
    private List<Studio.Resource> tabs = List.of();
    private List<Studio.Resource> motds = List.of();
    private List<Studio.Resource> chats = List.of();
    private List<Studio.Resource> messages = List.of();
    private List<Studio.Resource> announcements = List.of();
    private List<Studio.Resource> bossbars = List.of();
    private String announceMinute = "";
    private ServerPlayer arriving;
    private Object chatted;
    private Component chattedAs;
    private long ticks;
    private boolean broken;

    ModStudio(MinecraftServer server, Path folder, String version, BiConsumer<String, Throwable> warn) {
        this.server = server;
        this.root = folder.resolve("studio");
        this.warn = warn;
        studio = new Studio(root, version, warn, server::execute);
        live = new StudioLive(root, studio, warn);
        vars = new StudioVars(root, warn);
        text = new ModText(server, vars::fill);
        actions = new ModActions(server, text, vars, warn);
        commands = new ModCommands(server, studio, text, actions);
        rules = new ModRules(server, studio, actions, live::broadcast, warn);
        kind("scoreboard", list -> {
            scoreboards = list;
            shown.values().forEach(one -> one.boardAt = Long.MIN_VALUE / 2);
        });
        kind("tab", list -> {
            tabs = list;
            shown.values().forEach(one -> one.tabAt = Long.MIN_VALUE / 2);
        });
        kind("bossbar", list -> {
            bossbars = list;
            shown.values().forEach(one -> one.barAt = Long.MIN_VALUE / 2);
        });
        kind("motd", list -> {
            boolean changed = !list.equals(motds);
            motds = list;
            if (changed && (Object) server instanceof Restatus status) {
                status.monolab$restatus();
            }
        });
        kind("chat", list -> chats = list);
        kind("message", list -> messages = list);
        kind("announcement", this::announcements);
        kind("function", list -> actions.functions(list, studio));
        kind("command", commands::apply);
        kind("rule", rules::apply);
        live.start();
        rules.started();
    }

    private void kind(String kind, Consumer<List<Studio.Resource>> apply) {
        studio.add(new Studio.Feature() {
            @Override
            public String kind() {
                return kind;
            }

            @Override
            public void apply(List<Studio.Resource> resources) {
                apply.accept(resources);
            }
        });
    }

    void poll() {
        studio.poll();
    }

    void tests() {
        rules.tests(root.resolve("live"));
    }

    void save() {
        vars.save();
    }

    void stop() {
        commands.stop();
        actions.stop();
        shown.values().forEach(one -> {
            if (one.bar != null) {
                one.bar.removeAllPlayers();
            }
        });
        live.stop();
        vars.save();
    }

    void tick() {
        if (broken) {
            return;
        }
        try {
            ticks++;
            people();
            actions.tick();
            rules.tick();
            if (ticks % LOOK_EVERY == 0) {
                for (ServerPlayer player : server.getPlayerList().getPlayers()) {
                    look(player);
                }
                commands.tick();
            }
            if (ticks % 20 == 0) {
                rules.second();
                announce();
            }
        } catch (RuntimeException | LinkageError trouble) {
            broken = true;
            warn.accept("The studio stopped after an error. Restart the server to turn it on again.", trouble);
        }
    }

    private void people() {
        List<ServerPlayer> now = server.getPlayerList().getPlayers();
        for (ServerPlayer player : now) {
            if (here.put(player.getUUID(), player) == null) {
                joined(player, now.size());
            }
        }
        if (here.size() == now.size()) {
            return;
        }
        for (ServerPlayer player : List.copyOf(here.values())) {
            if (server.getPlayerList().getPlayer(player.getUUID()) == null) {
                here.remove(player.getUUID());
                left(player, now.size());
            }
        }
    }

    private void tell(String event, ServerPlayer player, int online) {
        live.broadcast(new Json().put("type", "player").put("event", event).put("name", player.getScoreboardName()).put("online", online).end());
    }

    private static boolean first(ServerPlayer player) {
        return player.getStats().getValue(Stats.CUSTOM.get(Stats.LEAVE_GAME)) == 0;
    }

    private void joined(ServerPlayer player, int online) {
        tell("join", player, online);
        for (Studio.Resource one : announcements) {
            if (StudioAnnouncements.schedule(one.data()).equals("after-join")) {
                announceJoins.add(new JoinWait(one.id(), player.getUUID(), StudioAnnouncements.delaySeconds(one.data())));
            }
        }
        rules.joined(player, first(player));
        look(player);
    }

    private void left(ServerPlayer player, int online) {
        tell("leave", player, online);
        announceJoins.removeIf(wait -> wait.player.equals(player.getUUID()));
        shown.remove(player.getUUID());
        clickedAt.remove(player.getUUID());
        rules.left(player);
        actions.left(player);
    }

    private void look(ServerPlayer player) {
        if (scoreboards.isEmpty() && tabs.isEmpty() && bossbars.isEmpty() && !shown.containsKey(player.getUUID())) {
            return;
        }
        Shown mine = shown.computeIfAbsent(player.getUUID(), id -> new Shown());
        board(player, mine);
        tab(player, mine);
        bar(player, mine);
    }

    private boolean due(Studio.Resource one, long last, int usual) {
        return ticks - last >= StudioData.number(one.data(), "refreshTicks", usual, 10, 20 * 60);
    }

    private void board(ServerPlayer player, Shown mine) {
        Studio.Resource one = scoreboards.isEmpty() ? null : text.pick(scoreboards, player);
        if (one == null) {
            if (mine.title != null) {
                player.connection.send(new ClientboundSetObjectivePacket(objective(mine.title), ClientboundSetObjectivePacket.METHOD_REMOVE));
                Objective usual = server.getScoreboard().getDisplayObjective(DisplaySlot.SIDEBAR);
                if (usual != null) {
                    player.connection.send(new ClientboundSetDisplayObjectivePacket(DisplaySlot.SIDEBAR, usual));
                }
                mine.title = null;
                mine.lines.clear();
            }
            return;
        }
        if (!due(one, mine.boardAt, 20)) {
            return;
        }
        mine.boardAt = ticks;
        Component title = text.render(StudioData.text(one.data(), "title", ""), player);
        if (mine.title == null) {
            Objective made = objective(title);
            player.connection.send(new ClientboundSetObjectivePacket(made, ClientboundSetObjectivePacket.METHOD_ADD));
            player.connection.send(new ClientboundSetDisplayObjectivePacket(DisplaySlot.SIDEBAR, made));
        } else if (!mine.title.equals(title)) {
            player.connection.send(new ClientboundSetObjectivePacket(objective(title), ClientboundSetObjectivePacket.METHOD_CHANGE));
        }
        mine.title = title;
        List<String> lines = StudioData.lines(one.data(), "lines");
        int count = Math.min(lines.size(), 15);
        boolean moved = mine.lines.size() != count;
        for (int at = count; at < mine.lines.size(); at++) {
            player.connection.send(new ClientboundResetScorePacket("line" + at, BOARD));
        }
        for (int at = 0; at < count; at++) {
            Component line = text.render(lines.get(at), player);
            if (moved || !line.equals(mine.lines.get(at))) {
                player.connection.send(new ClientboundSetScorePacket("line" + at, BOARD, count - at, Optional.of(line), Optional.of(BlankFormat.INSTANCE)));
            }
            if (at < mine.lines.size()) {
                mine.lines.set(at, line);
            } else {
                mine.lines.add(line);
            }
        }
        while (mine.lines.size() > count) {
            mine.lines.remove(mine.lines.size() - 1);
        }
    }

    private Objective objective(Component title) {
        return new Objective(server.getScoreboard(), BOARD, ObjectiveCriteria.DUMMY, title, ObjectiveCriteria.RenderType.INTEGER, false, BlankFormat.INSTANCE);
    }

    private void tab(ServerPlayer player, Shown mine) {
        Studio.Resource one = tabs.isEmpty() ? null : text.pick(tabs, player);
        if (one == null) {
            if (mine.tab) {
                mine.tab = false;
                player.connection.send(new ClientboundTabListPacket(Component.empty(), Component.empty()));
                rename(player, mine, null);
            }
            return;
        }
        if (!due(one, mine.tabAt, 40)) {
            return;
        }
        mine.tabAt = ticks;
        mine.tab = true;
        player.connection.send(new ClientboundTabListPacket(
                text.render(String.join("<newline>", StudioData.lines(one.data(), "header")), player),
                text.render(String.join("<newline>", StudioData.lines(one.data(), "footer")), player)));
        rename(player, mine, StudioData.has(one.data(), "playerName") ? text.render(StudioData.text(one.data(), "playerName", ""), player) : null);
    }

    private void rename(ServerPlayer player, Shown mine, Component name) {
        if (java.util.Objects.equals(mine.name, name)) {
            return;
        }
        mine.name = name;
        server.getPlayerList().broadcastAll(new ClientboundPlayerInfoUpdatePacket(ClientboundPlayerInfoUpdatePacket.Action.UPDATE_DISPLAY_NAME, player));
    }

    Component tabName(ServerPlayer player) {
        Shown mine = shown.get(player.getUUID());
        return mine == null ? null : mine.name;
    }

    private void bar(ServerPlayer player, Shown mine) {
        Studio.Resource one = bossbars.isEmpty() ? null : text.pick(bossbars, player);
        if (one == null) {
            if (mine.bar != null) {
                mine.bar.removeAllPlayers();
                mine.bar = null;
            }
            return;
        }
        boolean gone = mine.bar != null && !mine.bar.getPlayers().contains(player);
        if (!gone && !due(one, mine.barAt, 20)) {
            return;
        }
        mine.barAt = ticks;
        Component title = text.render(StudioData.text(one.data(), "title", ""), player);
        if (mine.bar == null) {
            mine.bar = Bridge.bar(title);
        } else {
            mine.bar.setName(title);
        }
        ModActions.paint(mine.bar, StudioData.text(one.data(), "color", "purple"), StudioData.text(one.data(), "style", "progress"),
                StudioData.decimal(one.data().get("progress"), 1));
        if (!mine.bar.getPlayers().contains(player)) {
            mine.bar.removeAllPlayers();
            mine.bar.addPlayer(player);
        }
    }

    private void announcements(List<Studio.Resource> list) {
        announcements = list;
        Set<String> ids = new HashSet<>();
        for (Studio.Resource one : list) {
            ids.add(one.id());
            String wrong = StudioAnnouncements.problem(one.data());
            if (wrong != null) {
                studio.problem("announcement", one.id(), wrong);
            }
        }
        announceState.keySet().retainAll(ids);
        announceStarted.retainAll(ids);
        announceJoins.removeIf(wait -> !ids.contains(wait.id));
    }

    private boolean due(Studio.Resource one, int[] state, boolean newMinute, String minute, String day) {
        String schedule = StudioAnnouncements.schedule(one.data());
        if (schedule.equals("daily")) {
            return newMinute && StudioAnnouncements.dailyDue(one.data(), minute, day);
        }
        if (schedule.equals("after-join")) {
            return false;
        }
        int wait = StudioAnnouncements.everySeconds(one.data());
        if (schedule.equals("after-start")) {
            boolean started = announceStarted.contains(one.id());
            wait = started ? StudioAnnouncements.repeatSeconds(one.data()) : StudioAnnouncements.delaySeconds(one.data());
            if (started && wait == 0) {
                return false;
            }
        }
        if (++state[0] < wait) {
            return false;
        }
        state[0] = 0;
        announceStarted.add(one.id());
        return true;
    }

    private void announce() {
        java.time.LocalDateTime now = java.time.LocalDateTime.now();
        String minute = String.format("%02d:%02d", now.getHour(), now.getMinute());
        boolean newMinute = !minute.equals(announceMinute);
        announceMinute = minute;
        String day = StudioAnnouncements.DAYS.get(now.getDayOfWeek().getValue() - 1);
        for (Studio.Resource one : announcements) {
            if (due(one, announceState.computeIfAbsent(one.id(), id -> new int[2]), newMinute, minute, day)) {
                announce(one, server.getPlayerList().getPlayers());
            }
        }
        for (JoinWait wait : List.copyOf(announceJoins)) {
            if (--wait.left >= 0) {
                continue;
            }
            announceJoins.remove(wait);
            ServerPlayer player = server.getPlayerList().getPlayer(wait.player);
            for (Studio.Resource one : announcements) {
                if (player != null && one.id().equals(wait.id) && StudioAnnouncements.schedule(one.data()).equals("after-join")) {
                    announce(one, List.of(player));
                }
            }
        }
    }

    private void announce(Studio.Resource one, List<ServerPlayer> players) {
        List<String> all = StudioData.filled(one.data(), "messages");
        if (all.isEmpty()) {
            return;
        }
        int[] state = announceState.computeIfAbsent(one.id(), id -> new int[2]);
        String next = all.get(Boolean.TRUE.equals(one.data().get("random")) ? random.nextInt(all.size()) : state[1]++ % all.size());
        for (ServerPlayer player : players) {
            if (text.shows(one.data(), player)) {
                player.sendSystemMessage(text.render(next, player));
            }
        }
    }

    Component motd() {
        Studio.Resource one = motds.isEmpty() ? null : text.pick(motds, null);
        List<String> lines = one == null ? List.of() : StudioData.lines(one.data(), "lines");
        return lines.isEmpty() ? null : text.render(String.join("<newline>", lines.subList(0, Math.min(2, lines.size()))), null);
    }

    Component chat(ServerPlayer player, Object message, Component said) {
        if (chats.isEmpty()) {
            return null;
        }
        if (chatted != message) {
            chatted = message;
            Studio.Resource one = text.pick(chats, player);
            chattedAs = one == null || !StudioData.has(one.data(), "format") ? null
                    : text.render(StudioData.text(one.data(), "format", ""), player, Map.of(), Map.of("message", said));
        }
        return chattedAs;
    }

    boolean chatting(ServerPlayer player, String said) {
        return rules.has("chat") && rules.fire("chat", player, Map.of("message", said));
    }

    boolean commanding(ServerPlayer player, String line, boolean known) {
        if (actions.busy()) {
            return false;
        }
        String clean = line.startsWith("/") ? line.substring(1) : line;
        if (rules.has("command") && rules.fire("command", player, Map.of("command", clean))) {
            return true;
        }
        Studio.Resource one = known || messages.isEmpty() ? null : text.pick(messages, player);
        if (one == null || !StudioData.has(one.data(), "unknownCommand")) {
            return false;
        }
        String said = StudioData.text(one.data(), "unknownCommand", "");
        if (!said.isBlank()) {
            player.sendSystemMessage(text.render(said, player, Map.of("command", clean), Map.of()));
        }
        return true;
    }

    void arriving(ServerPlayer player) {
        arriving = player;
    }

    private ServerPlayer named(Object value) {
        if (!(value instanceof Component name)) {
            return value instanceof String plain ? server.getPlayerList().getPlayerByName(plain) : null;
        }
        String own = name.getStyle().getInsertion();
        return server.getPlayerList().getPlayerByName(own != null ? own : name.getString());
    }

    Function<ServerPlayer, Component> said(Component usual) {
        if (messages.isEmpty() || !(usual.getContents() instanceof TranslatableContents told)) {
            return null;
        }
        String full = told.getKey();
        Object[] args = told.getArgs();
        String key = full.startsWith("multiplayer.player.joined") ? "join" : full.equals("multiplayer.player.left") ? "leave"
                : full.startsWith("death.") ? "death" : full.startsWith("chat.type.advancement.") ? "advancement" : null;
        if (key == null || args.length == 0) {
            return null;
        }
        ServerPlayer player = key.equals("join") && arriving != null ? arriving : named(args[0]);
        Studio.Resource one = player == null ? null : text.pick(messages, player);
        if (one == null) {
            return null;
        }
        Map<String, String> extra = new HashMap<>();
        if (key.equals("join") && first(player) && StudioData.has(one.data(), "firstJoin")) {
            key = "firstJoin";
        }
        if (key.equals("death")) {
            ServerPlayer killer = args.length > 1 ? named(args[1]) : null;
            extra.put("killer", killer == null || killer == player ? "" : killer.getScoreboardName());
            if (killer != null && killer != player && StudioData.has(one.data(), "deathByPlayer")) {
                key = "deathByPlayer";
            }
        }
        if (!StudioData.has(one.data(), key)) {
            return null;
        }
        Component line = line(one, key, player, extra, Map.of("message", usual,
                "advancement", args.length > 1 && args[1] instanceof Component title ? title : Component.empty()));
        return each -> line;
    }

    private Component line(Studio.Resource one, String key, ServerPlayer player, Map<String, String> extra, Map<String, Component> slots) {
        String given = StudioData.text(one.data(), key, "");
        return given.isBlank() ? null : text.render(given, player, extra, slots);
    }

    Component refused(Component usual, String name) {
        if (messages.isEmpty() || !(usual.getContents() instanceof TranslatableContents told)) {
            return null;
        }
        String full = told.getKey();
        String key = full.equals("multiplayer.disconnect.server_full") ? "full" : full.equals("multiplayer.disconnect.not_whitelisted") ? "whitelist"
                : full.startsWith("multiplayer.disconnect.banned") ? "ban" : null;
        Studio.Resource one = key == null ? null : text.pick(messages, null);
        if (one == null || !StudioData.has(one.data(), key)) {
            return null;
        }
        Object reason = told.getArgs().length > 0 ? told.getArgs()[0] : usual;
        return line(one, key, null, Map.of("player", name == null ? "" : name),
                Map.of("reason", reason instanceof Component part ? part : Component.literal(String.valueOf(reason))));
    }

    Component kicked(ServerPlayer player, Component why) {
        if (messages.isEmpty() || actions.busy()) {
            return null;
        }
        String full = why.getContents() instanceof TranslatableContents told ? told.getKey() : "";
        String key = full.isEmpty() || full.equals("multiplayer.disconnect.kicked") ? "kick"
                : full.startsWith("multiplayer.disconnect.banned") || full.equals("multiplayer.disconnect.ip_banned") ? "ban" : null;
        Studio.Resource one = key == null ? null : text.pick(messages, player);
        return one == null || !StudioData.has(one.data(), key) ? null : line(one, key, player, Map.of(), Map.of("reason", why));
    }

    boolean clicked(ServerPlayer player, String button, BlockPos at) {
        if (!rules.has("click")) {
            return false;
        }
        if (at != null) {
            clickedAt.put(player.getUUID(), ticks);
        } else if (ticks - clickedAt.getOrDefault(player.getUUID(), Long.MIN_VALUE / 2) <= 1) {
            return false;
        }
        return rules.fire("click", player, ModRules.at(button, at == null ? null : Bridge.levelOf(player).getBlockState(at), at));
    }

    void died(ServerPlayer player) {
        String killer = player.getKillCredit() instanceof ServerPlayer one && one != player ? one.getScoreboardName() : "";
        rules.fire("death", player, Map.of("killer", killer));
    }

    ModRules rules() {
        return rules;
    }
}
