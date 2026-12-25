package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;

final class StudioVars {
    private final Path file;
    private final BiConsumer<String, Throwable> warn;
    private final Map<String, Object> server = new ConcurrentHashMap<>();
    private final Map<UUID, Map<String, Object>> players = new ConcurrentHashMap<>();
    private volatile boolean dirty;

    StudioVars(Path studioRoot, BiConsumer<String, Throwable> warn) {
        this.file = studioRoot.resolve("data").resolve("variables.json");
        this.warn = warn;
        load();
    }

    Object get(String name, String scope, UUID player) {
        if ("server".equals(scope)) {
            return server.get(name);
        }
        Map<String, Object> mine = player == null ? null : players.get(player);
        return mine == null ? null : mine.get(name);
    }

    void change(String name, String scope, UUID player, String op, String value) {
        if (name.isBlank() || name.length() > 64 || !"server".equals(scope) && player == null) {
            return;
        }
        Map<String, Object> into = "server".equals(scope) ? server : players.computeIfAbsent(player, id -> new ConcurrentHashMap<>());
        into.put(name, StudioData.change(into.get(name), op, value));
        dirty = true;
    }

    String fill(String text, UUID player) {
        if (text == null || !text.contains("var:")) {
            return text == null ? "" : text;
        }
        StringBuilder out = new StringBuilder();
        int at = 0;
        while (at < text.length()) {
            int open = text.indexOf('<', at);
            int close = open < 0 ? -1 : text.indexOf('>', open);
            if (close < 0) {
                break;
            }
            String tag = text.substring(open + 1, close);
            Object value = null;
            if (tag.startsWith("var:")) {
                value = get(tag.substring(4), "server", null);
            } else if (tag.startsWith("pvar:") && player != null) {
                value = get(tag.substring(5), "player", player);
            } else {
                out.append(text, at, open + 1);
                at = open + 1;
                continue;
            }
            out.append(text, at, open).append(value == null ? "0" : StudioData.show(value));
            at = close + 1;
        }
        return out.append(text.substring(Math.min(at, text.length()))).toString();
    }

    private void load() {
        try {
            if (!Files.isRegularFile(file)) {
                return;
            }
            Map<String, Object> all = StudioData.map(MiniJson.parse(Files.readString(file, StandardCharsets.UTF_8)));
            copy(StudioData.object(all, "server"), server);
            for (Map.Entry<String, Object> one : StudioData.object(all, "players").entrySet()) {
                try {
                    copy(StudioData.map(one.getValue()), players.computeIfAbsent(UUID.fromString(one.getKey()), id -> new ConcurrentHashMap<>()));
                } catch (IllegalArgumentException skipped) {
                    continue;
                }
            }
        } catch (IOException | RuntimeException error) {
            warn.accept("Could not read studio/data/variables.json; starting with empty variables.", error);
        }
    }

    private static void copy(Map<String, Object> from, Map<String, Object> to) {
        from.forEach((key, value) -> {
            if (value != null) {
                to.put(key, value);
            }
        });
    }

    synchronized void save() {
        if (!dirty) {
            return;
        }
        dirty = false;
        StringBuilder all = new StringBuilder("{");
        players.forEach((id, mine) -> {
            if (mine.isEmpty()) {
                return;
            }
            if (all.length() > 1) {
                all.append(',');
            }
            all.append('"').append(id).append("\":").append(values(mine));
        });
        String text = new Json().put("schema", Studio.SCHEMA).raw("server", values(server)).raw("players", all.append('}').toString()).end();
        try {
            Files.createDirectories(file.getParent());
            Path temp = file.resolveSibling("variables.json.tmp");
            Files.writeString(temp, text, StandardCharsets.UTF_8);
            Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException error) {
            dirty = true;
            warn.accept("Could not save the studio variables", error);
        }
    }

    private static String values(Map<String, Object> from) {
        Json out = new Json();
        from.forEach((key, value) -> {
            if (value instanceof Double number) {
                out.raw(key, StudioData.show(number));
            } else {
                out.put(key, String.valueOf(value));
            }
        });
        return out.end();
    }
}
