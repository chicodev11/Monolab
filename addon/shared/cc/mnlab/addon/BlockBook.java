package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.BiConsumer;

final class BlockBook {
    static final String AIR = "minecraft:air";
    private static final int KEEP_MOVE_DAYS = 7;
    private static final int MOST_PENDING = 200_000;
    private static final double STEP = 0.25;
    private static final float TURN = 15f;

    record Foot(String name, UUID uuid, String world, double x, double y, double z, float yaw) {}

    private final Path folder;
    private final Path moveFolder;
    private final HistoryStore history;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Queue<HistoryStore.BlockRow> pending = new ConcurrentLinkedQueue<>();
    private final Queue<String> moves = new ConcurrentLinkedQueue<>();
    private final Queue<HistoryStore.ItemRow> items = new ConcurrentLinkedQueue<>();
    private final Map<UUID, double[]> lastSpot = new HashMap<>();
    private LocalDate sweptOn;
    private boolean broughtIn;

    BlockBook(HistoryStore history, Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.folder = folder;
        this.moveFolder = folder.resolve("moves");
        this.history = history;
        this.onTrouble = onTrouble;
    }

    static boolean on() {
        return AddonConfig.on("block-log");
    }

    void sample(List<Foot> people) {
        if (!on() || moves.size() >= MOST_PENDING) {
            lastSpot.clear();
            return;
        }
        long now = System.currentTimeMillis();
        Map<UUID, double[]> seen = new HashMap<>();
        for (Foot one : people) {
            double[] here = {one.x(), one.y(), one.z(), one.yaw()};
            double[] was = lastSpot.get(one.uuid());
            seen.put(one.uuid(), was);
            if (was != null) {
                double dx = here[0] - was[0], dy = here[1] - was[1], dz = here[2] - was[2];
                double turn = Math.abs(((here[3] - was[3]) % 360 + 540) % 360 - 180);
                if (dx * dx + dy * dy + dz * dz < STEP * STEP && turn < TURN) {
                    continue;
                }
            }
            seen.put(one.uuid(), here);
            moves.add(new Json()
                    .put("at", now)
                    .put("p", one.name())
                    .put("u", one.uuid().toString())
                    .put("w", one.world())
                    .put("x", Math.round(here[0] * 100) / 100.0)
                    .put("y", Math.round(here[1] * 100) / 100.0)
                    .put("z", Math.round(here[2] * 100) / 100.0)
                    .put("yaw", Math.round(here[3]))
                    .end());
        }
        lastSpot.clear();
        lastSpot.putAll(seen);
    }

    void item(HistoryStore.ItemRow row) {
        if (items.size() < MOST_PENDING) {
            items.add(row);
        }
    }

    boolean add(HistoryStore.Who who, String world, int x, int y, int z, String action, String from, String to, byte[] nbt) {
        if (!on() || pending.size() >= MOST_PENDING) {
            return false;
        }
        pending.add(new HistoryStore.BlockRow(System.currentTimeMillis(), who, world, x, y, z, action, from, to, nbt));
        return true;
    }

    static HistoryStore.Who cause(String name) {
        return new HistoryStore.Who("#" + name, "");
    }

    void rolled(String world, int x, int y, int z, String from, String to) {
        add(cause("rollback"), world, x, y, z, "rollback", from, to, null);
    }

    void edited(String world, int x, int y, int z, String from, String to, byte[] nbt) {
        add(cause("monolab"), world, x, y, z, to.equals(AIR) ? "break" : "place", from, to, nbt);
    }

    synchronized void flush() {
        LocalDate today = LocalDate.now();
        if (!broughtIn) {
            broughtIn = true;
            history.bringIn(folder.resolve("blocks"), false);
            history.bringIn(folder.resolve("items"), true);
        }
        history.write(drain(pending), drain(items));
        write(today);
        if (!today.equals(sweptOn)) {
            sweptOn = today;
            history.sweep();
            sweep(today);
        }
    }

    private static <T> List<T> drain(Queue<T> queue) {
        List<T> out = new ArrayList<>();
        for (T one = queue.poll(); one != null; one = queue.poll()) {
            out.add(one);
        }
        return out;
    }

    private void write(LocalDate today) {
        if (moves.isEmpty()) {
            return;
        }
        StringBuilder text = new StringBuilder(moves.size() * 140);
        for (String line = moves.poll(); line != null; line = moves.poll()) {
            text.append(line).append('\n');
        }
        try {
            Files.createDirectories(moveFolder);
            Files.writeString(moveFolder.resolve(today + ".jsonl"), text.toString(), StandardCharsets.UTF_8,
                    StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException error) {
            onTrouble.accept("Couldn't write the player moves.", error);
        }
    }

    private void sweep(LocalDate today) {
        if (!Files.isDirectory(moveFolder)) {
            return;
        }
        try (var found = Files.list(moveFolder)) {
            List<Path> all = found.toList();
            for (Path path : all) {
                String name = path.getFileName().toString();
                if (!name.endsWith(".jsonl")) {
                    continue;
                }
                try {
                    if (LocalDate.parse(name.substring(0, name.length() - ".jsonl".length())).isBefore(today.minusDays(KEEP_MOVE_DAYS))) {
                        Files.deleteIfExists(path);
                    }
                } catch (RuntimeException ignored) {
                }
            }
        } catch (IOException error) {
            onTrouble.accept("Couldn't delete old block logs.", error);
        }
    }
}
