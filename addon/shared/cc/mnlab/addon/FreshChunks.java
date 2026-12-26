package cc.mnlab.addon;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;
import java.util.zip.Deflater;
import java.util.zip.DeflaterOutputStream;

final class FreshChunks {
    interface Shot {
        int lowest();

        int count();

        String[] states(int section);

        String[] biomes(int section);

        byte[] light(int section, boolean sky);
    }

    interface Source {
        void take(String world, int x, int z, boolean changed, Consumer<Shot> then);

        default void sight(String world, Spot from, Spot to) {}
    }

    record Spot(int x, int z) {}

    record Answer(String world, Spot spot, byte[] data, boolean late, boolean fresh) {
        String json() {
            Json out = new Json().put("type", "ground").put("w", world).put("x", spot.x()).put("z", spot.z());
            if (data != null) {
                out.put("d", Base64.getEncoder().encodeToString(data));
            }
            if (late) {
                out.put("late", true);
            }
            if (fresh) {
                out.put("new", true);
            }
            return out.end();
        }

        void bytes(DataOutputStream out) throws IOException {
            out.writeUTF(world);
            out.writeInt(spot.x());
            out.writeInt(spot.z());
            out.writeByte((data == null ? 0 : 1) | (late ? 2 : 0) | (fresh ? 4 : 0));
            if (data != null) {
                out.write(data);
            }
        }
    }

    private record Place(String world, Spot spot) {}

    private record Sight(String world, Spot from, Spot to, Consumer<Answer> reply) {
        boolean sees(String where, int x, int z) {
            return world.equals(where) && x >= from.x() && x <= to.x() && z >= from.z() && z <= to.z();
        }
    }

    record Ask(String world, boolean changed, List<Spot> spots) {
        static Ask of(String text) {
            String[] parts = text.trim().split(" ");
            List<Spot> spots = new ArrayList<>();
            boolean changed = parts.length > 1 && parts[1].equals(CHANGED);
            for (int at = changed ? 2 : 1; at < parts.length && spots.size() < MOST; at++) {
                String[] pair = parts[at].split(",");
                if (pair.length != 2) {
                    return null;
                }
                try {
                    spots.add(new Spot(Integer.parseInt(pair[0]), Integer.parseInt(pair[1])));
                } catch (NumberFormatException broken) {
                    return null;
                }
            }
            return spots.isEmpty() ? null : new Ask(parts[0], changed, spots);
        }
    }

    static final String CHANGED = "changed";
    static final String SIGHT = "sight";
    static final int MOST = 64;
    private static final int TOGETHER = 16;
    private static final int WAITING = 32;
    private static final int MOST_SIGHTS = 16;
    private static final int MOST_FRESH = 1024;
    private static final long SIGHT_MS = 5_000;
    private static final long SETTLE_MS = 400;
    private static final long STUCK_MS = 5_000;
    private static final long WAIT_SECONDS = 3;
    private static final int END = 0;
    private static final int BYTE = 1;
    private static final int BYTES = 7;
    private static final int TEXT = 8;
    private static final int LIST = 9;
    private static final int COMPOUND = 10;
    private static final int LONGS = 12;

    private final Source source;
    private final Map<Sight, Long> sights = new ConcurrentHashMap<>();
    private final Set<Place> fresh = new LinkedHashSet<>();
    private long sentAt;
    private boolean sending;
    private final ThreadPoolExecutor worker = new ThreadPoolExecutor(1, 1, 10, TimeUnit.SECONDS, new LinkedBlockingQueue<>(WAITING), work -> {
        Thread thread = new Thread(work, "Monolab-chunks");
        thread.setDaemon(true);
        thread.setPriority(Thread.MIN_PRIORITY);
        return thread;
    }, new ThreadPoolExecutor.DiscardPolicy());

    FreshChunks(Source source) {
        this.source = source;
        worker.allowCoreThreadTimeOut(true);
    }

    void hear(String text, Consumer<Answer> reply) {
        String[] parts = text.trim().split(" ", 3);
        if (parts.length == 3 && parts[1].equals(SIGHT)) {
            Ask corners = Ask.of(parts[0] + " " + parts[2]);
            if (corners != null && corners.spots().size() == 2) {
                Sight sight = new Sight(corners.world(), corners.spots().get(0), corners.spots().get(1), reply);
                if (sights.containsKey(sight) || sights.size() < MOST_SIGHTS) {
                    sights.put(sight, System.currentTimeMillis() + SIGHT_MS);
                }
                source.sight(corners.world(), corners.spots().get(0), corners.spots().get(1));
            }
            return;
        }
        Ask ask = Ask.of(text);
        if (ask != null) {
            worker.execute(() -> answer(ask, false, reply));
        }
    }

    void appeared(String world, int x, int z) {
        long now = System.currentTimeMillis();
        sights.values().removeIf(end -> end < now);
        if (sights.keySet().stream().noneMatch(one -> one.sees(world, x, z))) {
            return;
        }
        synchronized (fresh) {
            if (fresh.size() < MOST_FRESH) {
                fresh.add(new Place(world, new Spot(x, z)));
            }
            if (sending && now - sentAt < STUCK_MS) {
                return;
            }
            sending = true;
            sentAt = now;
        }
        CompletableFuture.delayedExecutor(SETTLE_MS, TimeUnit.MILLISECONDS, worker).execute(this::send);
    }

    private void send() {
        while (true) {
            List<Place> some;
            synchronized (fresh) {
                some = fresh.stream().limit(TOGETHER).toList();
                some.forEach(fresh::remove);
                sending = !some.isEmpty();
                sentAt = System.currentTimeMillis();
            }
            if (some.isEmpty()) {
                return;
            }
            Map<String, List<Spot>> worlds = new LinkedHashMap<>();
            some.forEach(one -> worlds.computeIfAbsent(one.world(), name -> new ArrayList<>()).add(one.spot()));
            worlds.forEach((world, spots) -> answer(new Ask(world, true, spots), true, one -> {
                if (one.data() == null) {
                    return;
                }
                sights.keySet().stream()
                        .filter(sight -> sight.sees(world, one.spot().x(), one.spot().z()))
                        .map(Sight::reply)
                        .distinct()
                        .forEach(reply -> reply.accept(one));
            }));
        }
    }

    private void answer(Ask ask, boolean appeared, Consumer<Answer> reply) {
        for (int from = 0; from < ask.spots().size(); from += TOGETHER) {
            List<Spot> some = ask.spots().subList(from, Math.min(ask.spots().size(), from + TOGETHER));
            List<CompletableFuture<Shot>> shots = new ArrayList<>();
            for (Spot spot : some) {
                CompletableFuture<Shot> shot = new CompletableFuture<>();
                shots.add(shot);
                source.take(ask.world(), spot.x(), spot.z(), ask.changed(), shot::complete);
            }
            for (int at = 0; at < some.size(); at++) {
                byte[] data = null;
                boolean late = false;
                try {
                    Shot shot = shots.get(at).get(WAIT_SECONDS, TimeUnit.SECONDS);
                    if (shot != null) {
                        data = pack(shot);
                    }
                } catch (InterruptedException stopped) {
                    Thread.currentThread().interrupt();
                    return;
                } catch (ExecutionException | TimeoutException | IOException | RuntimeException unknown) {
                    late = true;
                }
                reply.accept(new Answer(ask.world(), some.get(at), data, late, appeared));
            }
        }
    }

    static byte[] pack(Shot shot) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        Deflater fast = new Deflater(Deflater.BEST_SPEED);
        try (DataOutputStream out = new DataOutputStream(new DeflaterOutputStream(bytes, fast, 8192))) {
            out.writeByte(COMPOUND);
            out.writeUTF("");
            name(out, BYTE, "isLightOn");
            out.writeByte(1);
            name(out, LIST, "sections");
            out.writeByte(COMPOUND);
            out.writeInt(shot.count());
            for (int at = 0; at < shot.count(); at++) {
                name(out, BYTE, "Y");
                out.writeByte(shot.lowest() + at);
                name(out, COMPOUND, "block_states");
                paletted(out, shot.states(at), 4);
                String[] biomes = shot.biomes(at);
                if (biomes != null) {
                    name(out, COMPOUND, "biomes");
                    paletted(out, biomes, 1);
                }
                light(out, "BlockLight", shot.light(at, false));
                light(out, "SkyLight", shot.light(at, true));
                out.writeByte(END);
            }
            out.writeByte(END);
        } finally {
            fast.end();
        }
        return bytes.toByteArray();
    }

    private static void name(DataOutputStream out, int type, String name) throws IOException {
        out.writeByte(type);
        out.writeUTF(name);
    }

    private static void light(DataOutputStream out, String name, byte[] list) throws IOException {
        if (list == null || list.length != 2048) {
            return;
        }
        name(out, BYTES, name);
        out.writeInt(list.length);
        out.write(list);
    }

    private static void paletted(DataOutputStream out, String[] cells, int least) throws IOException {
        Map<String, Integer> palette = new LinkedHashMap<>();
        int[] ids = new int[cells == null ? 0 : cells.length];
        for (int at = 0; at < ids.length; at++) {
            Integer id = palette.get(cells[at]);
            if (id == null) {
                id = palette.size();
                palette.put(cells[at], id);
            }
            ids[at] = id;
        }
        if (palette.isEmpty()) {
            palette.put("minecraft:air", 0);
        }
        name(out, LIST, "palette");
        out.writeByte(TEXT);
        out.writeInt(palette.size());
        for (String one : palette.keySet()) {
            out.writeUTF(one);
        }
        if (palette.size() > 1) {
            int bits = Math.max(least, 32 - Integer.numberOfLeadingZeros(palette.size() - 1));
            int each = 64 / bits;
            long[] data = new long[(ids.length + each - 1) / each];
            for (int at = 0; at < ids.length; at++) {
                data[at / each] |= (long) ids[at] << (at % each * bits);
            }
            name(out, LONGS, "data");
            out.writeInt(data.length);
            for (long one : data) {
                out.writeLong(one);
            }
        }
        out.writeByte(END);
    }
}
