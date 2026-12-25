package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.LocalDate;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;

final class SceneBook {
    static final double REACH = 32;
    static final int MOST_MOBS = 120;
    private static final int MOST_LINES = 60_000;
    private static final int LONGEST_CHAT = 256;
    private static final long KEEP_MS = 4 * 60_000;
    private static final long AFTER_MS = 75_000;
    private static final long AGAIN_MS = 30_000;
    private static final long CHECK_MS = 5_000;
    private static final long BREAK_GAP_MS = 20_000;
    private static final int BREAKS = 60;
    private static final int KEEP_DAYS = 2;
    private static final long MOST_BYTES = 64L * 1024 * 1024;
    private static final double STEP = 0.3;
    private static final float TURN = 25f;
    private static final Set<String> NATURAL = Set.of(
            "stone", "deepslate", "dirt", "grass_block", "sand", "gravel", "netherrack", "granite", "diorite", "andesite",
            "tuff", "basalt", "blackstone", "end_stone", "short_grass", "tall_grass", "clay", "wheat", "carrots", "potatoes",
            "beetroots", "nether_wart", "sugar_cane", "bamboo", "cactus", "pumpkin", "melon", "terracotta", "soul_sand",
            "soul_soil", "obsidian", "snow", "ice", "mud", "calcite", "kelp", "kelp_plant");

    private record Line(long at, String text) {}

    private record Mark(double x, double y, double z, float yaw, long at, String world) {}

    private record Vital(double health, double most, int food, long at) {}

    private static final class Breaks {
        private int count;
        private long last;
    }

    private final Path flag;
    private final Path folder;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Deque<Line> ring = new ArrayDeque<>();
    private final Map<Integer, Mark> mobs = new HashMap<>();
    private final Map<UUID, Vital> vitals = new HashMap<>();
    private final Map<UUID, Breaks> breaks = new HashMap<>();
    private volatile boolean on;
    private volatile long until;
    private long checkedAt;
    private LocalDate sweptOn;

    SceneBook(Path root, BiConsumer<String, Throwable> onTrouble) {
        this.flag = root.resolve("clips.on");
        this.folder = root.resolve("scene");
        this.onTrouble = onTrouble;
    }

    boolean on() {
        return on;
    }

    boolean begin(long now, Set<UUID> here) {
        if (now - checkedAt >= CHECK_MS) {
            checkedAt = now;
            on = BlockBook.on() && Files.isRegularFile(flag);
        }
        if (!on) {
            mobs.clear();
            vitals.clear();
            synchronized (breaks) {
                breaks.clear();
            }
            synchronized (ring) {
                ring.clear();
            }
            return false;
        }
        vitals.keySet().removeIf(one -> !here.contains(one));
        return true;
    }

    void vital(UUID uuid, String name, double health, double most, int food, long now) {
        Vital was = vitals.get(uuid);
        if (was != null && was.health() == health && was.most() == most && was.food() == food && now - was.at() < AGAIN_MS) {
            return;
        }
        vitals.put(uuid, new Vital(health, most, food, now));
        add(now, new Json()
                .put("k", "h")
                .put("at", now)
                .put("p", name)
                .put("hp", health)
                .put("max", most)
                .put("food", food));
    }

    void mob(int id, String type, String world, double x, double y, double z, float yaw, double height, String name, long now) {
        Mark was = mobs.get(id);
        if (was != null && now - was.at() < AGAIN_MS) {
            double dx = x - was.x(), dy = y - was.y(), dz = z - was.z();
            double turn = Math.abs(((yaw - was.yaw()) % 360 + 540) % 360 - 180);
            if (dx * dx + dy * dy + dz * dz < STEP * STEP && turn < TURN) {
                return;
            }
        }
        mobs.put(id, new Mark(x, y, z, yaw, now, world));
        add(now, new Json()
                .put("k", "m")
                .put("at", now)
                .put("i", id)
                .put("t", type)
                .put("w", world)
                .fine("x", x)
                .fine("y", y)
                .fine("z", z)
                .put("yaw", Math.round(yaw))
                .put("ht", height)
                .put("nm", name));
    }

    void gone(Set<Integer> seen, long now) {
        mobs.entrySet().removeIf(one -> {
            if (seen.contains(one.getKey())) {
                return false;
            }
            Mark last = one.getValue();
            add(now, new Json()
                    .put("k", "m")
                    .put("at", now)
                    .put("i", one.getKey())
                    .put("w", last.world())
                    .fine("x", last.x())
                    .fine("y", last.y())
                    .fine("z", last.z())
                    .put("gone", true));
            return true;
        });
    }

    private void add(long now, Json line) {
        synchronized (ring) {
            ring.addLast(new Line(now, line.end()));
            while (ring.size() > MOST_LINES) {
                ring.removeFirst();
            }
        }
    }

    void hold() {
        if (on) {
            until = System.currentTimeMillis() + AFTER_MS;
        }
    }

    void broke(UUID player, String block) {
        if (!on || NATURAL.contains(block) || block.endsWith("_ore") || block.endsWith("_log") || block.endsWith("_leaves")) {
            return;
        }
        long now = System.currentTimeMillis();
        int count;
        synchronized (breaks) {
            Breaks one = breaks.computeIfAbsent(player, key -> new Breaks());
            one.count = now - one.last > BREAK_GAP_MS ? 1 : one.count + 1;
            one.last = now;
            count = one.count;
        }
        if (count >= BREAKS) {
            hold();
        }
    }

    void said(String player, String text) {
        if (!on) {
            return;
        }
        long now = System.currentTimeMillis();
        add(now, new Json()
                .put("k", "c")
                .put("at", now)
                .put("p", player)
                .put("m", text.length() > LONGEST_CHAT ? text.substring(0, LONGEST_CHAT) : text));
    }

    synchronized void flush() {
        LocalDate today = LocalDate.now();
        if (!today.equals(sweptOn)) {
            sweptOn = today;
            sweep(today);
        }
        long now = System.currentTimeMillis();
        List<Line> out = new ArrayList<>();
        synchronized (ring) {
            if (now <= until) {
                out.addAll(ring);
                ring.clear();
            } else {
                while (!ring.isEmpty() && ring.peekFirst().at() < now - KEEP_MS) {
                    ring.removeFirst();
                }
            }
        }
        if (out.isEmpty()) {
            return;
        }
        StringBuilder text = new StringBuilder(out.size() * 150);
        out.forEach(one -> text.append(one.text()).append('\n'));
        try {
            Files.createDirectories(folder);
            Path file = folder.resolve(today + ".jsonl");
            if (Files.exists(file) && Files.size(file) > MOST_BYTES) {
                return;
            }
            Files.writeString(file, text.toString(), StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException error) {
            onTrouble.accept("Couldn't write the recording details.", error);
        }
    }

    private void sweep(LocalDate today) {
        if (!Files.isDirectory(folder)) {
            return;
        }
        try (var found = Files.list(folder)) {
            for (Path path : found.toList()) {
                String name = path.getFileName().toString();
                if (name.endsWith(".jsonl") && name.substring(0, name.length() - ".jsonl".length()).compareTo(today.minusDays(KEEP_DAYS).toString()) < 0) {
                    Files.deleteIfExists(path);
                }
            }
        } catch (IOException error) {
            onTrouble.accept("Couldn't delete old recording details.", error);
        }
    }
}
