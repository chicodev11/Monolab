package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.BiConsumer;

final class DeathLog {
    static final String FILE = "deaths.json";
    static final int MOST_EACH = 10;
    static final int MOST = 1000;
    static final int MOST_TEXT = 300;

    private record Death(String player, String uuid, String world, double x, double y, double z, long at, String text) {
        String json() {
            return new Json()
                    .put("player", player)
                    .put("uuid", uuid)
                    .put("world", world)
                    .put("x", x)
                    .put("y", y)
                    .put("z", z)
                    .put("at", at)
                    .put("text", text)
                    .end();
        }
    }

    private final Path folder;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Queue<Death> pending = new ConcurrentLinkedQueue<>();
    private List<Death> kept;
    private boolean unsaved;

    DeathLog(Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.folder = folder;
        this.onTrouble = onTrouble;
    }

    void add(String player, UUID uuid, String world, double x, double y, double z, String text) {
        add(player, uuid, world, x, y, z, System.currentTimeMillis(), text);
    }

    void add(String player, UUID uuid, String world, double x, double y, double z, long at, String text) {
        String said = text == null ? "" : text.length() > MOST_TEXT ? text.substring(0, MOST_TEXT) : text;
        pending.add(new Death(player, uuid.toString(), world, x, y, z, at, said));
    }

    synchronized void flush() {
        if (pending.isEmpty() && !unsaved) {
            return;
        }
        if (kept == null) {
            kept = read();
        }
        for (Death one = pending.poll(); one != null; one = pending.poll()) {
            kept.add(one);
            unsaved = true;
        }
        trim();
        write();
    }

    private void trim() {
        Map<String, Integer> counts = new HashMap<>();
        List<Death> recent = new ArrayList<>();
        for (int at = kept.size() - 1; at >= 0 && recent.size() < MOST; at--) {
            Death one = kept.get(at);
            if (counts.merge(one.uuid(), 1, Integer::sum) <= MOST_EACH) {
                recent.add(0, one);
            }
        }
        kept = recent;
    }

    private List<Death> read() {
        List<Death> found = new ArrayList<>();
        Path file = folder.resolve(FILE);
        if (!Files.isRegularFile(file)) {
            return found;
        }
        try {
            if (MiniJson.parse(Files.readString(file, StandardCharsets.UTF_8)) instanceof Map<?, ?> root
                    && root.get("deaths") instanceof List<?> list) {
                for (Object item : list) {
                    if (item instanceof Map<?, ?> one && one.get("uuid") instanceof String uuid && one.get("world") instanceof String world) {
                        found.add(new Death(
                                word(one, "player"), uuid, world, number(one, "x"), number(one, "y"), number(one, "z"),
                                (long) number(one, "at"), word(one, "text")));
                    }
                }
            }
        } catch (IOException | RuntimeException error) {
            onTrouble.accept("Couldn't read the death locations.", error);
        }
        return found;
    }

    private static String word(Map<?, ?> from, String key) {
        return from.get(key) instanceof String text ? text : "";
    }

    private static double number(Map<?, ?> from, String key) {
        return from.get(key) instanceof Number found ? found.doubleValue() : 0;
    }

    private void write() {
        StringBuilder list = new StringBuilder("[");
        for (Death one : kept) {
            list.append(list.length() > 1 ? ",\n" : "\n").append(one.json());
        }
        try {
            Files.createDirectories(folder);
            Path temporary = folder.resolve(FILE + ".tmp");
            Files.writeString(temporary, new Json().put("schema", 1).raw("deaths", list.append("\n]").toString()).end(), StandardCharsets.UTF_8);
            Files.move(temporary, folder.resolve(FILE), StandardCopyOption.REPLACE_EXISTING);
            unsaved = false;
        } catch (IOException error) {
            onTrouble.accept("Couldn't write the death locations.", error);
        }
    }
}
