package cc.mnlab.addon;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Deque;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

final class Pregen {
    interface Ground {
        boolean has(String world);

        Path regions(String world);

        void make(String world, int x, int z, Runnable done);

        int loaded(String world);

        int players();

        double mspt();
    }

    record Task(String world, int x, int z, int rx, int rz, boolean round) {
        boolean holds(int chunkX, int chunkZ) {
            double dx = Math.abs(chunkX * 16 + 8.0 - x);
            double dz = Math.abs(chunkZ * 16 + 8.0 - z);
            return round ? dx * dx / ((double) rx * rx) + dz * dz / ((double) rz * rz) <= 1 : dx <= rx + 8.0 && dz <= rz + 8.0;
        }

        int side() {
            return Math.max(rx, rz) / 512 + 2;
        }
    }

    static final int STEP_MS = 50;
    private static final int LARGEST = 100_000;
    private static final int TELL_MS = 5_000;
    private static final int STUCK_MS = 120_000;
    private static final double BUSY_MSPT = 45;
    private static final double EASY_MSPT = 38;
    private static final int MOST_LOADED = 4_000;
    private static final int READS_A_STEP = 400;
    private static final byte[] STATUS = {8, 0, 6, 'S', 't', 'a', 't', 'u', 's'};

    private final Ground ground;
    private final Path file;
    private final Consumer<String> say;
    private final BiConsumer<String, Throwable> warn;
    private final AtomicInteger flying = new AtomicInteger();
    private final Deque<int[]> next = new ArrayDeque<>();

    private Task task;
    private boolean going;
    private int ring;
    private long total;
    private long before;
    private long seen;
    private int regionSize;
    private volatile int[] last;
    private volatile long landedAt;
    private int baseLoaded;
    private double limit = 8;
    private long toldAt;
    private long toldSeen;
    private double rate;
    private volatile int turn;
    private volatile boolean awake;
    private boolean resume;
    private boolean calm;

    Pregen(Ground ground, Path folder, Consumer<String> say, BiConsumer<String, Throwable> warn) {
        this.ground = ground;
        this.file = folder.resolve("pregen.json");
        this.say = say;
        this.warn = warn;
        restore();
    }

    boolean awake() {
        return awake;
    }

    static int[] region(int at) {
        if (at == 0) {
            return new int[] {0, 0};
        }
        int round = (int) Math.ceil((Math.sqrt(at + 1.0) - 1) / 2);
        int side = 2 * round;
        int from = at - (2 * round - 1) * (2 * round - 1);
        int edge = from / side;
        int along = from % side;
        return switch (edge) {
            case 0 -> new int[] {round, -round + 1 + along};
            case 1 -> new int[] {round - 1 - along, round};
            case 2 -> new int[] {-round, round - 1 - along};
            default -> new int[] {-round + 1 + along, -round};
        };
    }

    private static int regions(Task task) {
        int side = 2 * task.side() + 1;
        return side * side;
    }

    private static int count(Task task, int at) {
        int[] region = region(at);
        int baseX = (Math.floorDiv(task.x(), 512) + region[0]) * 32;
        int baseZ = (Math.floorDiv(task.z(), 512) + region[1]) * 32;
        int found = 0;
        for (int z = 0; z < 32; z++) {
            for (int x = 0; x < 32; x++) {
                found += task.holds(baseX + x, baseZ + z) ? 1 : 0;
            }
        }
        return found;
    }

    synchronized String obey(String[] words) {
        String verb = words.length == 0 ? "status" : words[0].toLowerCase(Locale.ROOT);
        switch (verb) {
            case "start" -> {
                return start(words);
            }
            case "pause" -> {
                if (task == null) {
                    return "There is no chunk generation to pause.";
                }
                going = false;
                keep();
                say.accept("Pregen paused for " + task.world() + "." + progress());
                return null;
            }
            case "continue" -> {
                if (task == null) {
                    return "There is no chunk generation to continue.";
                }
                if (going) {
                    say.accept("Pregen running for " + task.world() + "." + progress());
                } else {
                    begin();
                }
                return null;
            }
            case "cancel" -> {
                if (task == null) {
                    return "There is no chunk generation to cancel.";
                }
                String world = task.world();
                forget();
                say.accept("Pregen cancelled for " + world + ".");
                return null;
            }
            case "status" -> {
                return task == null ? "No chunks are being generated." : (going ? "Pregen running for " : "Pregen paused for ") + task.world() + "." + progress();
            }
            default -> {
                return "Use start, pause, continue, cancel or status.";
            }
        }
    }

    private String start(String[] words) {
        if (words.length < 6) {
            return "Use: start <world> <x> <z> <radius x> <radius z> [square|circle]";
        }
        Task asked;
        try {
            asked = new Task(words[1], Integer.parseInt(words[2]), Integer.parseInt(words[3]), Integer.parseInt(words[4]),
                    Integer.parseInt(words[5]), words.length > 6 && words[6].equals("circle"));
        } catch (NumberFormatException wrong) {
            return "The place and size have to be whole numbers.";
        }
        if (!ground.has(asked.world())) {
            return "There is no world called " + asked.world() + ".";
        }
        if (Math.min(asked.rx(), asked.rz()) < 1 || Math.max(asked.rx(), asked.rz()) > LARGEST) {
            return "Choose a radius between 1 and " + LARGEST + " blocks.";
        }
        if (Math.abs((long) asked.x()) > 29_000_000 || Math.abs((long) asked.z()) > 29_000_000) {
            return "That place is outside the world.";
        }
        if (going) {
            return "Chunks are already being generated for " + task.world() + ".";
        }
        task = asked;
        ring = 0;
        before = 0;
        total = 0;
        last = null;
        begin();
        return null;
    }

    private void begin() {
        going = true;
        calm = false;
        awake = true;
        next.clear();
        seen = 0;
        regionSize = 0;
        if (total == 0) {
            long all = 0;
            for (int at = 0; at < regions(task); at++) {
                all += count(task, at);
            }
            total = Math.max(1, all);
        }
        limit = 8;
        rate = 0;
        toldAt = System.currentTimeMillis();
        toldSeen = 0;
        landedAt = toldAt;
        baseLoaded = Math.max(0, ground.loaded(task.world()));
        turn++;
        flying.set(0);
        keep();
        say.accept("Pregen running for " + task.world() + "." + progress());
    }

    private void forget() {
        task = null;
        going = false;
        awake = false;
        next.clear();
        try {
            Files.deleteIfExists(file);
        } catch (IOException stuck) {
            warn.accept("Couldn't forget the chunk generation.", stuck);
        }
    }

    synchronized void stop() {
        if (task != null) {
            calm = true;
            keep();
        }
        going = false;
        awake = false;
    }

    synchronized void step() {
        if (!going) {
            awake = false;
            return;
        }
        long now = System.currentTimeMillis();
        if (now - toldAt >= TELL_MS) {
            double pace = Math.max(0, seen - flying.get() - toldSeen) * 1000.0 / (now - toldAt);
            rate = rate == 0 ? pace : rate * 0.6 + pace * 0.4;
            toldAt = now;
            toldSeen = seen - flying.get();
            say.accept("Pregen running for " + task.world() + "." + progress());
        }
        if (flying.get() > 0 && now - landedAt > STUCK_MS) {
            going = false;
            keep();
            warn.accept("Chunk generation paused: the server stopped answering.", null);
            say.accept("Pregen paused for " + task.world() + "." + progress());
            return;
        }
        pace();
        int reads = READS_A_STEP;
        while (flying.get() < limit && reads > 0 && ground.loaded(task.world()) - baseLoaded < MOST_LOADED) {
            int[] at = next.poll();
            if (at == null) {
                if (flying.get() > 0) {
                    return;
                }
                if (!advance()) {
                    finish();
                    return;
                }
                continue;
            }
            seen++;
            reads--;
            if (at[2] == 1 && full(at[0], at[1])) {
                last = at;
                continue;
            }
            ask(at);
        }
    }

    private void ask(int[] at) {
        int mine = turn;
        if (flying.getAndIncrement() == 0) {
            landedAt = System.currentTimeMillis();
        }
        ground.make(task.world(), at[0], at[1], () -> {
            if (mine != turn) {
                return;
            }
            last = at;
            landedAt = System.currentTimeMillis();
            flying.decrementAndGet();
        });
    }

    private void pace() {
        int cores = Runtime.getRuntime().availableProcessors();
        boolean watched = ground.players() > 0;
        double most = watched ? Math.max(4, cores / 2.0) : Math.min(96, cores * 4.0);
        double mspt = ground.mspt();
        double edge = watched ? BUSY_MSPT - 10 : BUSY_MSPT;
        if (mspt > edge) {
            limit = Math.max(1, limit * 0.9);
        } else if (mspt < (watched ? EASY_MSPT - 10 : EASY_MSPT)) {
            limit += 0.25;
        }
        Runtime memory = Runtime.getRuntime();
        if (memory.maxMemory() - memory.totalMemory() + memory.freeMemory() < memory.maxMemory() / 12) {
            most = 2;
        }
        limit = Math.min(limit, most);
    }

    private boolean advance() {
        if (regionSize > 0) {
            before += regionSize;
            seen -= regionSize;
            toldSeen -= regionSize;
            regionSize = 0;
            ring++;
            keep();
        }
        while (ring < regions(task)) {
            fill(ring);
            if (!next.isEmpty()) {
                regionSize = next.size();
                return true;
            }
            ring++;
        }
        return false;
    }

    private void fill(int at) {
        int[] region = region(at);
        int regionX = Math.floorDiv(task.x(), 512) + region[0];
        int regionZ = Math.floorDiv(task.z(), 512) + region[1];
        byte[] places = new byte[4096];
        Path folder = ground.regions(task.world());
        Path held = folder == null ? null : folder.resolve("r." + regionX + "." + regionZ + ".mca");
        if (held != null && Files.isRegularFile(held)) {
            try (RandomAccessFile in = new RandomAccessFile(held.toFile(), "r")) {
                if (in.length() >= 8192) {
                    in.readFully(places);
                }
            } catch (IOException unreadable) {
                Arrays.fill(places, (byte) 0);
            }
        }
        for (int z = 0; z < 32; z++) {
            for (int step = 0; step < 32; step++) {
                int x = (z & 1) == 0 ? step : 31 - step;
                if (task.holds(regionX * 32 + x, regionZ * 32 + z)) {
                    int spot = (z * 32 + x) * 4;
                    boolean saved = (places[spot] | places[spot + 1] | places[spot + 2] | places[spot + 3]) != 0;
                    next.add(new int[] {regionX * 32 + x, regionZ * 32 + z, saved ? 1 : 0});
                }
            }
        }
    }

    private boolean full(int chunkX, int chunkZ) {
        Path folder = ground.regions(task.world());
        return folder != null && full(folder.resolve("r." + (chunkX >> 5) + "." + (chunkZ >> 5) + ".mca"), chunkX & 31, chunkZ & 31);
    }

    static boolean full(Path region, int x, int z) {
        try (RandomAccessFile in = new RandomAccessFile(region.toFile(), "r")) {
            in.seek((z * 32L + x) * 4);
            int place = in.readInt();
            if (place == 0) {
                return false;
            }
            in.seek((place >>> 8) * 4096L);
            int size = in.readInt();
            int kind = in.readUnsignedByte();
            if (size < 2 || size > 16 * 1024 * 1024 || kind < 1 || kind > 3) {
                return false;
            }
            byte[] packed = new byte[size - 1];
            in.readFully(packed);
            var bytes = new java.io.ByteArrayInputStream(packed);
            try (var plain = kind == 1 ? new GZIPInputStream(bytes) : kind == 2 ? new InflaterInputStream(bytes) : bytes) {
                return done(plain.readAllBytes());
            }
        } catch (IOException unreadable) {
            return false;
        }
    }

    static boolean done(byte[] tag) {
        for (int at = 0; at + STATUS.length + 2 < tag.length; at++) {
            if (tag[at] == 8 && Arrays.equals(tag, at, at + STATUS.length, STATUS, 0, STATUS.length)) {
                int size = (tag[at + STATUS.length] & 0xFF) << 8 | tag[at + STATUS.length + 1] & 0xFF;
                int from = at + STATUS.length + 2;
                String status = from + size > tag.length ? "" : new String(tag, from, size, StandardCharsets.UTF_8);
                if (status.equals("minecraft:full") || status.equals("full")) {
                    return true;
                }
            }
        }
        return false;
    }

    private void finish() {
        String world = task.world();
        String said = progress();
        forget();
        say.accept("Pregen finished for " + world + "." + said);
    }

    private String progress() {
        long made = Math.min(total, before + Math.max(0, seen - flying.get()));
        StringBuilder out = new StringBuilder(String.format(Locale.ROOT, " Processed: %d chunks (%.2f%%)", made, made * 100.0 / Math.max(1, total)));
        if (rate > 0.05) {
            long left = Math.round((total - made) / rate);
            out.append(String.format(Locale.ROOT, ", ETA: %d:%02d:%02d, Rate: %.1f cps", left / 3600, left / 60 % 60, left % 60, rate));
        }
        int[] at = last;
        if (at != null) {
            out.append(", Current: ").append(at[0]).append(", ").append(at[1]);
        }
        return out.append(", Area: ").append(task.x()).append(' ').append(task.z()).append(' ').append(task.rx()).append(' ').append(task.rz())
                .append(task.round() ? " circle" : " square").toString();
    }

    private void keep() {
        try {
            Files.createDirectories(file.getParent());
            Path half = file.resolveSibling("pregen.json.tmp");
            Files.writeString(half, new Json()
                    .put("world", task.world())
                    .put("x", (long) task.x())
                    .put("z", (long) task.z())
                    .put("rx", (long) task.rx())
                    .put("rz", (long) task.rz())
                    .put("round", task.round())
                    .put("ring", (long) ring)
                    .put("before", before)
                    .put("total", total)
                    .put("going", going)
                    .put("calm", calm)
                    .end());
            Files.move(half, file, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException stuck) {
            warn.accept("Couldn't save the chunk generation.", stuck);
        }
    }

    private void restore() {
        if (!Files.isRegularFile(file)) {
            return;
        }
        try {
            if (MiniJson.parse(Files.readString(file)) instanceof Map<?, ?> held && held.get("world") instanceof String world) {
                task = new Task(world, number(held, "x"), number(held, "z"), Math.max(1, number(held, "rx")), Math.max(1, number(held, "rz")),
                        Boolean.TRUE.equals(held.get("round")));
                ring = number(held, "ring");
                before = number(held, "before");
                total = number(held, "total");
                resume = Boolean.TRUE.equals(held.get("going")) && Boolean.TRUE.equals(held.get("calm"));
            }
        } catch (IOException | RuntimeException broken) {
            task = null;
            warn.accept("Couldn't read the unfinished chunk generation.", broken);
        }
    }

    synchronized void wake() {
        if (task == null) {
            return;
        }
        if (!ground.has(task.world())) {
            return;
        }
        if (resume) {
            begin();
        } else {
            say.accept("Pregen paused for " + task.world() + "." + progress());
        }
    }

    private static int number(Map<?, ?> held, String key) {
        return held.get(key) instanceof Number one ? one.intValue() : 0;
    }
}
