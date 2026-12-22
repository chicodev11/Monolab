package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;

final class LiveFeed {
    static final int TICKS = 2;
    static final double REACH = 48;
    static final int MOST_THINGS = 160;
    private static final long FRESH_MS = 10_000;
    private static final long CHECK_MS = 1_000;
    private static final int KEEP = 256;
    private static final int KEEP_CHAT = 32;
    private static final int LONGEST_CHAT = 200;

    private final Path flag;
    private final Path out;
    private final Path temp;
    private final BiConsumer<String, Throwable> onTrouble;
    private final ArrayDeque<String> recent = new ArrayDeque<>();
    private final ArrayDeque<String> chats = new ArrayDeque<>();
    private final Map<UUID, Integer> swings = new ConcurrentHashMap<>();
    private final Map<UUID, Integer> swinging = new ConcurrentHashMap<>();
    private volatile boolean on;
    private long checkedAt;
    private long chatSeq;
    private long seq;
    private boolean warned;
    private ExecutorService writer;

    LiveFeed(Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.flag = folder.resolve("watch.on");
        this.out = folder.resolve("watch.json");
        this.temp = folder.resolve("watch.json.tmp");
        this.onTrouble = onTrouble;
    }

    void check() {
        long now = System.currentTimeMillis();
        if (now - checkedAt < CHECK_MS) {
            return;
        }
        checkedAt = now;
        try {
            on = Files.isRegularFile(flag) && now - Files.getLastModifiedTime(flag).toMillis() < FRESH_MS;
        } catch (IOException missing) {
            on = false;
        }
        if (!on) {
            synchronized (recent) {
                recent.clear();
            }
            synchronized (chats) {
                chats.clear();
            }
            swings.clear();
            swinging.clear();
        }
    }

    boolean on() {
        return on;
    }

    void swing(UUID player) {
        if (on) {
            swings.merge(player, 1, Integer::sum);
        }
    }

    void swingAt(UUID player, int time) {
        if (time < 0) {
            swinging.remove(player);
            return;
        }
        Integer before = swinging.put(player, time);
        if (before == null || time < before) {
            swing(player);
        }
    }

    void chat(String player, String text) {
        if (!on) {
            return;
        }
        synchronized (chats) {
            chatSeq++;
            chats.addLast(new Json()
                    .put("s", chatSeq)
                    .put("at", System.currentTimeMillis())
                    .put("p", player)
                    .put("m", text.length() > LONGEST_CHAT ? text.substring(0, LONGEST_CHAT) : text)
                    .end());
            while (chats.size() > KEEP_CHAT) {
                chats.removeFirst();
            }
        }
    }

    void block(String player, String world, int x, int y, int z, boolean place, String to) {
        if (!on) {
            return;
        }
        synchronized (recent) {
            seq++;
            recent.addLast(new Json()
                    .put("s", seq)
                    .put("at", System.currentTimeMillis())
                    .put("p", player)
                    .put("w", world)
                    .put("x", x)
                    .put("y", y)
                    .put("z", z)
                    .put("a", place ? "place" : "break")
                    .put("to", place ? state(to) : "minecraft:air")
                    .end());
            while (recent.size() > KEEP) {
                recent.removeFirst();
            }
        }
    }

    static String state(String raw) {
        if (!raw.startsWith("Block{")) {
            return raw;
        }
        int end = raw.indexOf('}');
        return end < 0 ? raw : raw.substring("Block{".length(), end) + raw.substring(end + 1);
    }

    synchronized void write(String text) {
        try {
            Files.createDirectories(out.getParent());
            Files.writeString(temp, text, StandardCharsets.UTF_8);
            try {
                Files.move(temp, out, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException busy) {
                Files.writeString(out, text, StandardCharsets.UTF_8);
            }
        } catch (IOException error) {
            if (!warned) {
                warned = true;
                onTrouble.accept("Couldn't write the live watch file.", error);
            }
        }
    }

    void writeSoon(String text) {
        if (writer == null) {
            writer = Executors.newSingleThreadExecutor(work -> {
                Thread thread = new Thread(work, "Monolab-watch");
                thread.setDaemon(true);
                return thread;
            });
        }
        writer.execute(() -> write(text));
    }

    void stop() {
        on = false;
        if (writer != null) {
            writer.shutdown();
            writer = null;
        }
    }

    Sheet sheet() {
        return new Sheet();
    }

    final class Sheet {
        private final StringBuilder people = new StringBuilder("[");
        private final StringBuilder things = new StringBuilder("[");
        private final Set<Integer> seen = new HashSet<>();
        private final List<String> storms = new ArrayList<>();
        private final Json times = new Json();
        private int count;

        void player(
                String name,
                UUID uuid,
                String world,
                double x,
                double y,
                double z,
                float yaw,
                float pitch,
                float body,
                boolean sneak,
                String hand) {
            comma(people);
            people.append(new Json()
                    .put("n", name)
                    .put("u", uuid.toString())
                    .put("w", world)
                    .put("x", x)
                    .put("y", y)
                    .put("z", z)
                    .put("yaw", Math.round(yaw))
                    .put("pitch", Math.round(pitch))
                    .put("body", Math.round(body))
                    .put("sw", swings.getOrDefault(uuid, 0))
                    .put("sneak", sneak)
                    .put("hand", hand)
                    .end());
        }

        boolean full() {
            return count >= MOST_THINGS;
        }

        boolean fresh(int id) {
            return seen.add(id);
        }

        void thing(
                int id,
                UUID uuid,
                String type,
                String world,
                double x,
                double y,
                double z,
                float yaw,
                double width,
                double height,
                String group,
                String item,
                String name) {
            comma(things);
            things.append(new Json()
                    .put("i", id)
                    .put("u", uuid.toString())
                    .put("t", type)
                    .put("w", world)
                    .put("x", x)
                    .put("y", y)
                    .put("z", z)
                    .put("yaw", Math.round(yaw))
                    .put("wd", width)
                    .put("ht", height)
                    .put("k", group)
                    .put("it", item)
                    .put("nm", name)
                    .end());
            count++;
        }

        void world(String world, long time, boolean storm) {
            times.put(world, time);
            if (storm) {
                storms.add(world);
            }
        }

        private void comma(StringBuilder list) {
            if (list.length() > 1) {
                list.append(',');
            }
        }

        String end() {
            long last;
            String blocks;
            synchronized (recent) {
                blocks = "[" + String.join(",", recent) + "]";
                last = seq;
            }
            String talk;
            synchronized (chats) {
                talk = "[" + String.join(",", chats) + "]";
            }
            return new Json()
                    .put("at", System.currentTimeMillis())
                    .put("seq", last)
                    .raw("players", people.append(']').toString())
                    .raw("blocks", blocks)
                    .raw("times", times.end())
                    .raw("things", things.append(']').toString())
                    .raw("chats", talk)
                    .put("storms", storms)
                    .end();
        }
    }
}
