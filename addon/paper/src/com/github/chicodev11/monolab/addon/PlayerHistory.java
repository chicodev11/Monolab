package com.github.chicodev11.monolab.addon;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerKickEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.Plugin;

/**
 * Player history the app's Players tab shows: first and last seen, total play time, sessions (with dates, kept
 * across days unlike latest.log) and events (deaths, advancements, kicks, world and game mode changes, and the
 * studio {@code history} action's own entries). One {@code players/<uuid>.json} each in the add-on's folder, kept in
 * memory while the player is on and written a little later off the server threads. Commands and chat are not kept.
 */
final class PlayerHistory implements Listener {
    static final int MOST_SESSIONS = 200;
    static final int MOST_EVENTS = 500;
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

    private final Plugin plugin;
    private final Path folder;
    private final BiConsumer<String, Throwable> warn;
    private final Map<UUID, JsonObject> open = new ConcurrentHashMap<>();
    private final Set<UUID> dirty = ConcurrentHashMap.newKeySet();

    PlayerHistory(Plugin plugin, Path folder, BiConsumer<String, Throwable> warn) {
        this.plugin = plugin;
        this.folder = folder.resolve("players");
        this.warn = warn;
    }

    /** The {@code history} action: {@code entry} (a short kind of your own, like "vote") and {@code text}. */
    void register(StudioActions actions) {
        actions.action("history", (step, run) -> {
            Player player = run.player();
            if (player == null) {
                return;
            }
            String entry = StudioText.text(step, "entry", "note").trim();
            String kind = entry.matches("[a-z0-9_.-]{1,32}") ? entry : "note";
            note(player, kind, actions.plain(StudioText.text(step, "text", ""), run));
        });
        for (Player player : Bukkit.getOnlinePlayers()) {
            begin(player, false);
        }
    }

    private Path fileOf(UUID id) {
        return folder.resolve(id + ".json");
    }

    private JsonObject of(UUID id) {
        return open.computeIfAbsent(id, key -> {
            try {
                Path file = fileOf(key);
                if (Files.isRegularFile(file)) {
                    JsonElement read = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8));
                    if (read.isJsonObject()) {
                        return read.getAsJsonObject();
                    }
                }
            } catch (IOException | RuntimeException error) {
                warn.accept("Could not read the player history of " + key, error);
            }
            JsonObject made = new JsonObject();
            made.addProperty("schema", 1);
            made.addProperty("uuid", key.toString());
            made.add("sessions", new JsonArray());
            made.add("events", new JsonArray());
            return made;
        });
    }

    private static JsonArray list(JsonObject history, String key) {
        if (!(history.get(key) instanceof JsonArray list)) {
            JsonArray made = new JsonArray();
            history.add(key, made);
            return made;
        }
        return list;
    }

    private void begin(Player player, boolean joined) {
        long now = System.currentTimeMillis() / 1000;
        JsonObject history = of(player.getUniqueId());
        synchronized (history) {
            history.addProperty("name", player.getName());
            if (!history.has("firstSeen")) {
                history.addProperty("firstSeen", now);
            }
            history.addProperty("lastSeen", now);
            JsonArray sessions = list(history, "sessions");
            JsonObject last = sessions.isEmpty() ? null : sessions.get(sessions.size() - 1).getAsJsonObject();
            if (last == null || last.has("end")) {
                JsonObject session = new JsonObject();
                session.addProperty("start", now);
                session.addProperty("world", player.getWorld().getName());
                sessions.add(session);
                trim(sessions, MOST_SESSIONS);
            }
        }
        if (joined) {
            dirty.add(player.getUniqueId());
        }
    }

    private void note(Player player, String kind, String text) {
        JsonObject history = of(player.getUniqueId());
        synchronized (history) {
            JsonObject event = new JsonObject();
            event.addProperty("at", System.currentTimeMillis() / 1000);
            event.addProperty("kind", kind);
            event.addProperty("text", text.length() > 300 ? text.substring(0, 300) : text);
            JsonArray events = list(history, "events");
            events.add(event);
            trim(events, MOST_EVENTS);
        }
        dirty.add(player.getUniqueId());
    }

    private static void trim(JsonArray list, int most) {
        while (list.size() > most) {
            list.remove(0);
        }
    }

    private static String plain(Component component) {
        return component == null ? "" : PlainTextComponentSerializer.plainText().serialize(component);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        boolean first = !player.hasPlayedBefore();
        begin(player, true);
        if (first) {
            note(player, "first_join", "");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent event) {
        Player player = event.getPlayer();
        UUID id = player.getUniqueId();
        JsonObject history = of(id);
        long now = System.currentTimeMillis() / 1000;
        synchronized (history) {
            history.addProperty("lastSeen", now);
            JsonArray sessions = list(history, "sessions");
            if (!sessions.isEmpty() && sessions.get(sessions.size() - 1) instanceof JsonObject last && !last.has("end")) {
                last.addProperty("end", now);
                long start = last.has("start") ? last.get("start").getAsLong() : now;
                long total = history.has("playSeconds") ? history.get("playSeconds").getAsLong() : 0;
                history.addProperty("playSeconds", total + Math.max(0, now - start));
            }
        }
        dirty.add(id);
        Bukkit.getAsyncScheduler().runNow(plugin, task -> {
            save(id);
            open.remove(id);
        });
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(PlayerDeathEvent event) {
        note(event.getPlayer(), "death", plain(event.deathMessage()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onAdvancement(PlayerAdvancementDoneEvent event) {
        var display = event.getAdvancement().getDisplay();
        if (display == null || !display.doesAnnounceToChat() && display.isHidden()) {
            return;
        }
        note(event.getPlayer(), "advancement", plain(display.title()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onKick(PlayerKickEvent event) {
        note(event.getPlayer(), "kick", plain(event.reason()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onWorld(PlayerChangedWorldEvent event) {
        note(event.getPlayer(), "world", event.getFrom().getName() + " → " + event.getPlayer().getWorld().getName());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onGameMode(PlayerGameModeChangeEvent event) {
        note(event.getPlayer(), "gamemode", event.getNewGameMode().name().toLowerCase(java.util.Locale.ROOT));
    }

    /** Every minute, off the server threads: writes the histories that changed. */
    void flush() {
        for (UUID id : List.copyOf(dirty)) {
            save(id);
        }
    }

    private void save(UUID id) {
        if (!dirty.remove(id)) {
            return;
        }
        JsonObject history = open.get(id);
        if (history == null) {
            return;
        }
        String text;
        synchronized (history) {
            text = GSON.toJson(history);
        }
        try {
            Files.createDirectories(folder);
            Path file = fileOf(id);
            Path temp = folder.resolve(id + ".json.tmp");
            Files.writeString(temp, text, StandardCharsets.UTF_8);
            Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException error) {
            dirty.add(id);
            warn.accept("Could not save the player history of " + id, error);
        }
    }

    /** When the plugin turns off: ends the open sessions and writes everything here. */
    void stop() {
        long now = System.currentTimeMillis() / 1000;
        for (Map.Entry<UUID, JsonObject> one : open.entrySet()) {
            JsonObject history = one.getValue();
            synchronized (history) {
                JsonArray sessions = list(history, "sessions");
                if (!sessions.isEmpty() && sessions.get(sessions.size() - 1) instanceof JsonObject last && !last.has("end")) {
                    last.addProperty("end", now);
                    long start = last.has("start") ? last.get("start").getAsLong() : now;
                    long total = history.has("playSeconds") ? history.get("playSeconds").getAsLong() : 0;
                    history.addProperty("playSeconds", total + Math.max(0, now - start));
                    history.addProperty("lastSeen", now);
                }
            }
            dirty.add(one.getKey());
        }
        flush();
        open.clear();
    }
}
