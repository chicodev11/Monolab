package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

final class LiveFeed {
    static final int TICKS = 1;
    private static final int THINGS_EVERY = 2;
    private static final String AIR = "minecraft:air";
    static final double REACH = 48;
    static final int MOST_THINGS = 160;
    private static final long FRESH_MS = 10_000;
    private static final long CHECK_MS = 1_000;
    private static final int KEEP = 2048;
    private static final int KEEP_KNOWN = 4096;
    private static final long KNOWN_MS = 1_000;
    private static final int KEEP_CHAT = 32;
    private static final int LONGEST_CHAT = 200;
    private static final int KEEP_SOUNDS = 64;

    private volatile FreshChunks chunks;
    private final Path flag;
    private final Path out;
    private final Path temp;
    private final BiConsumer<String, Throwable> onTrouble;
    private final WatchLine line;
    private final ArrayDeque<WatchLine.Note> recent = new ArrayDeque<>();
    private record Known(String state, long at) {}

    private final Map<String, Known> known = new LinkedHashMap<>() {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Known> oldest) {
            return size() > KEEP_KNOWN;
        }
    };
    private record Place(String world, int x, int y, int z) {}

    private final Map<Place, Object> tide = new LinkedHashMap<>();
    private int spilled;
    private final ArrayDeque<WatchLine.Note> chats = new ArrayDeque<>();
    private final Map<UUID, Integer> swings = new ConcurrentHashMap<>();
    private final Map<UUID, Integer> swinging = new ConcurrentHashMap<>();
    private final ArrayDeque<WatchLine.Note> sounds = new ArrayDeque<>();
    private volatile Set<UUID> eyes = Set.of();
    private volatile boolean deaf;
    private UUID filed;
    private long soundSeq;
    private volatile boolean on;
    private boolean flagged;
    private long checkedAt;
    private long chatSeq;
    private long seq;
    private boolean warned;
    private ExecutorService writer;
    private Map<Integer, WatchLine.Thing> kept;
    private int sheets;

    LiveFeed(Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.flag = folder.resolve("watch.on");
        this.out = folder.resolve("watch.json");
        this.temp = folder.resolve("watch.json.tmp");
        this.onTrouble = onTrouble;
        this.line = new WatchLine(folder.resolve("watch-live.json"), onTrouble);
    }

    void driver(Consumer<String> hears) {
        line.driver(hears);
    }

    void ground(FreshChunks source) {
        chunks = source;
        line.ground(source::hear);
    }

    void appeared(String world, int x, int z) {
        FreshChunks source = chunks;
        if (on && source != null) {
            source.appeared(world, x, z);
        }
    }

    void listen() {
        line.start();
    }

    void check() {
        long now = System.currentTimeMillis();
        if (now - checkedAt >= CHECK_MS) {
            checkedAt = now;
            try {
                flagged = Files.isRegularFile(flag) && now - Files.getLastModifiedTime(flag).toMillis() < FRESH_MS;
            } catch (IOException missing) {
                flagged = false;
            }
            filed = flagged ? filedEyes() : null;
        }
        on = flagged || line.busy();
        Set<UUID> wanted = new HashSet<>();
        if (on) {
            line.eyes(wanted);
            if (filed != null) {
                wanted.add(filed);
            }
        }
        eyes = Set.copyOf(wanted);
        if (!on) {
            synchronized (tide) {
                tide.clear();
                spilled = 0;
            }
            synchronized (recent) {
                recent.clear();
                known.clear();
            }
            synchronized (chats) {
                chats.clear();
            }
            synchronized (sounds) {
                sounds.clear();
            }
            swings.clear();
            swinging.clear();
            kept = null;
        }
    }

    private UUID filedEyes() {
        try {
            return Files.size(flag) > 64 ? null : WatchLine.who(Files.readString(flag, StandardCharsets.UTF_8));
        } catch (IOException unreadable) {
            return null;
        }
    }

    void trouble(String message, Throwable error) {
        if (!deaf) {
            deaf = true;
            onTrouble.accept(message, error);
        }
    }

    Set<UUID> eyes() {
        return eyes;
    }

    void sound(UUID listener, String id, double volume, double pitch, double[] spot, Integer entity) {
        if (!eyes.contains(listener)) {
            return;
        }
        synchronized (sounds) {
            soundSeq++;
            Json out = new Json()
                    .put("seq", soundSeq)
                    .put("uuid", listener.toString())
                    .put("id", id)
                    .put("volume", Math.round(volume * 100))
                    .put("pitch", Math.round(pitch * 100));
            if (spot != null) {
                out.put("x", spot[0]).put("y", spot[1]).put("z", spot[2]);
            }
            if (entity != null) {
                out.put("entity", entity.longValue());
            }
            sounds.addLast(new WatchLine.Note(soundSeq, out.end()));
            while (sounds.size() > KEEP_SOUNDS) {
                sounds.removeFirst();
            }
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
            chats.addLast(new WatchLine.Note(chatSeq, new Json()
                    .put("s", chatSeq)
                    .put("at", System.currentTimeMillis())
                    .put("p", player)
                    .put("m", text.length() > LONGEST_CHAT ? text.substring(0, LONGEST_CHAT) : text)
                    .end()));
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
            note(player, world, x, y, z, place ? state(to) : AIR);
        }
    }

    void seen(String world, int x, int y, int z, Object state) {
        if (!on) {
            return;
        }
        Place at = new Place(world, x, y, z);
        synchronized (tide) {
            if (tide.size() >= KEEP && !tide.containsKey(at)) {
                spilled++;
            } else {
                tide.put(at, state);
            }
        }
    }

    private void pour() {
        Map<Place, Object> all;
        int lost;
        synchronized (tide) {
            if (tide.isEmpty()) {
                return;
            }
            all = new LinkedHashMap<>(tide);
            lost = spilled;
            tide.clear();
            spilled = 0;
        }
        if (lost > 0) {
            synchronized (recent) {
                seq += lost;
            }
        }
        all.forEach((at, state) -> changed(at.world(), at.x(), at.y(), at.z(), state.toString()));
    }

    void changed(String world, int x, int y, int z, String raw) {
        if (!on) {
            return;
        }
        String to = state(raw);
        if (to.equals("minecraft:cave_air") || to.equals("minecraft:void_air")) {
            to = AIR;
        }
        synchronized (recent) {
            Known last = known.get(world + ' ' + x + ' ' + y + ' ' + z);
            if (last == null || !last.state().equals(to) || System.currentTimeMillis() - last.at() > KNOWN_MS) {
                note("", world, x, y, z, to);
            }
        }
    }

    private void note(String player, String world, int x, int y, int z, String to) {
        long now = System.currentTimeMillis();
        known.put(world + ' ' + x + ' ' + y + ' ' + z, new Known(to, now));
        seq++;
        recent.addLast(new WatchLine.Note(seq, new Json()
                .put("s", seq)
                .put("at", now)
                .put("p", player)
                .put("w", world)
                .put("x", x)
                .put("y", y)
                .put("z", z)
                .put("a", to.equals(AIR) ? "break" : "place")
                .put("to", to)
                .end(), new WatchLine.Change(now, player, world, x, y, z, to)));
        while (recent.size() > KEEP) {
            recent.removeFirst();
        }
    }

    static String pose(String name, boolean wet, boolean riding) {
        return switch (name) {
            case "SLEEPING" -> "sleep";
            case "FALL_FLYING" -> "glide";
            case "SPIN_ATTACK" -> "spin";
            case "SWIMMING" -> wet ? "swim" : "crawl";
            case "SITTING" -> "ride";
            default -> riding ? "ride" : null;
        };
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

    void publish(WatchLine.Frame frame) {
        line.offer(frame);
        if (flagged && sheets % THINGS_EVERY == 0) {
            writeSoon(frame);
        }
    }

    private void writeSoon(WatchLine.Frame frame) {
        if (writer == null) {
            writer = Executors.newSingleThreadExecutor(work -> {
                Thread thread = new Thread(work, "Monolab-watch");
                thread.setDaemon(true);
                return thread;
            });
        }
        writer.execute(() -> write(frame.text()));
    }

    void stop() {
        on = false;
        line.stop();
        if (writer != null) {
            writer.shutdown();
            writer = null;
        }
    }

    Sheet sheet() {
        pour();
        sheets++;
        return new Sheet(sheets % THINGS_EVERY == 0 ? null : kept);
    }

    final class Sheet {
        private final Map<String, String> people = new LinkedHashMap<>();
        private final Map<Integer, WatchLine.Thing> things;
        private final boolean resting;
        private final Set<Integer> seen = new HashSet<>();
        private final Map<String, String> views = new LinkedHashMap<>();
        private final List<String> storms = new ArrayList<>();
        private final Map<String, Long> times = new LinkedHashMap<>();

        private Sheet(Map<Integer, WatchLine.Thing> before) {
            resting = before != null;
            things = resting ? before : new LinkedHashMap<>();
        }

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
                String pose,
                Integer bed,
                String hand,
                String wear,
                boolean dead) {
            Json one = new Json()
                    .put("n", name)
                    .put("u", uuid.toString())
                    .put("w", world)
                    .fine("x", x)
                    .fine("y", y)
                    .fine("z", z)
                    .put("yaw", (double) yaw)
                    .put("pitch", (double) pitch)
                    .put("body", Math.round(body))
                    .put("sw", swings.getOrDefault(uuid, 0))
                    .put("sneak", sneak)
                    .put("hand", hand);
            lie(one, pose, bed);
            if (wear != null) {
                one.put("wr", wear);
            }
            people.put(uuid.toString(), (dead ? one.put("dead", true) : one).end());
        }

        void view(UUID uuid, String json) {
            views.put(uuid.toString(), json);
        }

        boolean full() {
            return resting || things.size() >= MOST_THINGS;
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
                String name,
                String pose,
                Integer bed,
                String hand,
                String wear,
                boolean dead) {
            if (resting) {
                return;
            }
            String head = new Json().put("i", id).put("u", uuid.toString()).put("t", type).put("w", world).end();
            Json rest = new Json()
                    .put("wd", width)
                    .put("ht", height)
                    .put("k", group)
                    .put("it", item)
                    .put("nm", name);
            lie(rest, pose, bed);
            if (hand != null) {
                rest.put("hd", hand);
            }
            if (wear != null) {
                rest.put("wr", wear);
            }
            String tail = (dead ? rest.put("dead", true) : rest).end();
            String spot = new Json().fine("x", x).fine("y", y).fine("z", z).put("yaw", Math.round(yaw)).end();
            String move = fine(x) + "," + fine(y) + "," + fine(z) + "," + Math.round(yaw);
            things.put(id, new WatchLine.Thing(head + tail, move, join(head, spot, tail)));
        }

        private static void lie(Json one, String pose, Integer bed) {
            if (pose != null) {
                one.put("ps", pose);
            }
            if (bed != null) {
                one.put("bd", bed);
            }
        }

        void world(String world, long time, boolean storm) {
            times.put(world, time);
            if (storm) {
                storms.add(world);
            }
        }

        private static double fine(double value) {
            return Math.round(value * 1000.0) / 1000.0;
        }

        private static String join(String head, String spot, String tail) {
            return head.substring(0, head.length() - 1) + "," + spot.substring(1, spot.length() - 1) + "," + tail.substring(1);
        }

        WatchLine.Frame end() {
            kept = things;
            long last;
            List<WatchLine.Note> blocks;
            synchronized (recent) {
                blocks = List.copyOf(recent);
                last = seq;
            }
            List<WatchLine.Note> talk;
            synchronized (chats) {
                talk = List.copyOf(chats);
            }
            List<WatchLine.Note> heard;
            synchronized (sounds) {
                heard = List.copyOf(sounds);
            }
            return new WatchLine.Frame(System.currentTimeMillis(), last, people, things, times, storms, blocks, talk, views, heard);
        }
    }
}
