package cc.mnlab.addon;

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

final class PlayerBook {
    private static final int MOST_SESSIONS = 200;
    private static final int MOST_EVENTS = 500;
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

    private final Path folder;
    private final BiConsumer<String, Throwable> warn;
    private final Map<UUID, JsonObject> open = new ConcurrentHashMap<>();
    private final Set<UUID> dirty = ConcurrentHashMap.newKeySet();

    PlayerBook(Path folder, BiConsumer<String, Throwable> warn) {
        this.folder = folder.resolve("players");
        this.warn = warn;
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

    void begin(UUID id, String name, String world, boolean joined) {
        long now = System.currentTimeMillis() / 1000;
        JsonObject history = of(id);
        synchronized (history) {
            history.addProperty("name", name);
            if (!history.has("firstSeen")) {
                history.addProperty("firstSeen", now);
            }
            history.addProperty("lastSeen", now);
            JsonArray sessions = list(history, "sessions");
            JsonObject last = sessions.isEmpty() ? null : sessions.get(sessions.size() - 1).getAsJsonObject();
            if (last == null || last.has("end")) {
                JsonObject session = new JsonObject();
                session.addProperty("start", now);
                session.addProperty("world", world);
                sessions.add(session);
                trim(sessions, MOST_SESSIONS);
            }
        }
        if (joined) {
            dirty.add(id);
        }
    }

    void note(UUID id, String kind, String text) {
        JsonObject history = of(id);
        synchronized (history) {
            JsonObject event = new JsonObject();
            event.addProperty("at", System.currentTimeMillis() / 1000);
            event.addProperty("kind", kind);
            event.addProperty("text", text.length() > 300 ? text.substring(0, 300) : text);
            JsonArray events = list(history, "events");
            events.add(event);
            trim(events, MOST_EVENTS);
        }
        dirty.add(id);
    }

    private static void trim(JsonArray list, int most) {
        while (list.size() > most) {
            list.remove(0);
        }
    }

    void quit(UUID id) {
        JsonObject history = of(id);
        synchronized (history) {
            end(history, System.currentTimeMillis() / 1000);
        }
        dirty.add(id);
    }

    void close(UUID id) {
        save(id);
        open.remove(id);
    }

    private static void end(JsonObject history, long now) {
        JsonArray sessions = list(history, "sessions");
        if (!sessions.isEmpty() && sessions.get(sessions.size() - 1) instanceof JsonObject last && !last.has("end")) {
            last.addProperty("end", now);
            long start = last.has("start") ? last.get("start").getAsLong() : now;
            long total = history.has("playSeconds") ? history.get("playSeconds").getAsLong() : 0;
            history.addProperty("playSeconds", total + Math.max(0, now - start));
            history.addProperty("lastSeen", now);
        }
    }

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

    void stop() {
        long now = System.currentTimeMillis() / 1000;
        open.forEach((id, history) -> {
            synchronized (history) {
                end(history, now);
            }
            dirty.add(id);
        });
        flush();
        open.clear();
    }
}
