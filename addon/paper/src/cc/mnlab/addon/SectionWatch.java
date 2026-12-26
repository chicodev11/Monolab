package cc.mnlab.addon;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.World;

final class SectionWatch {
    private record Area(String world, FreshChunks.Spot from, FreshChunks.Spot to) {}

    private record Key(String world, int x, int z) {}

    private record Held(Object chunk, Object[] sections) {}

    private static final long LASTS_MS = 5_000;
    private static final long BUDGET_NANOS = 1_000_000;
    private static final int PACE = 4;
    private static final int MOST_CHUNKS = 2_500;
    private static final int MOST_AREAS = 4;

    private final Map<Area, Long> areas = new ConcurrentHashMap<>();
    private final Map<Key, Held> held = new HashMap<>();
    private final ArrayDeque<Key> queue = new ArrayDeque<>();
    private int rest;
    private boolean broken;
    private Method handle;
    private Method chunkAt;
    private Method sectionsOf;
    private Method statesOf;
    private Method copy;
    private Method get;
    private Field data;
    private Method storage;
    private Method raw;
    private Method bits;

    void look(String world, FreshChunks.Spot from, FreshChunks.Spot to) {
        long wide = (long) to.x() - from.x() + 1;
        long deep = (long) to.z() - from.z() + 1;
        if (wide < 1 || deep < 1 || wide > MOST_CHUNKS || deep > MOST_CHUNKS || wide * deep > MOST_CHUNKS) {
            return;
        }
        Area area = new Area(world, from, to);
        if (areas.containsKey(area) || areas.size() < MOST_AREAS) {
            areas.put(area, System.currentTimeMillis() + LASTS_MS);
        }
    }

    void tick(LiveFeed feed) {
        if (broken || Regions.FOLIA) {
            return;
        }
        long now = System.currentTimeMillis();
        areas.values().removeIf(end -> end < now);
        if (areas.isEmpty() || !feed.on()) {
            held.clear();
            queue.clear();
            return;
        }
        if (queue.isEmpty()) {
            if (++rest < PACE) {
                return;
            }
            rest = 0;
            gather();
        }
        long end = System.nanoTime() + BUDGET_NANOS;
        try {
            while (!queue.isEmpty() && System.nanoTime() < end) {
                read(queue.poll(), feed);
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError unknown) {
            broken = true;
            held.clear();
            feed.trouble("Block changes far from players can't be shown live on this server version.", unknown);
        }
    }

    private void gather() {
        Set<Key> all = new HashSet<>();
        for (Area area : areas.keySet()) {
            World world = worldOf(area.world());
            if (world == null) {
                continue;
            }
            for (int x = area.from().x(); x <= area.to().x(); x++) {
                for (int z = area.from().z(); z <= area.to().z(); z++) {
                    if (world.isChunkLoaded(x, z)) {
                        all.add(new Key(area.world(), x, z));
                    }
                }
            }
        }
        held.keySet().retainAll(all);
        queue.addAll(all);
    }

    private static World worldOf(String name) {
        NamespacedKey key = NamespacedKey.fromString(name);
        return key == null ? null : Bukkit.getWorld(key);
    }

    private void read(Key key, LiveFeed feed) throws ReflectiveOperationException {
        World world = worldOf(key.world());
        if (world == null || !world.isChunkLoaded(key.x(), key.z()) || !world.getPlayersSeeingChunk(key.x(), key.z()).isEmpty()) {
            held.remove(key);
            return;
        }
        if (handle == null) {
            handle = world.getClass().getMethod("getHandle");
        }
        Object level = handle.invoke(world);
        if (chunkAt == null) {
            chunkAt = level.getClass().getMethod("getChunkIfLoaded", int.class, int.class);
        }
        Object chunk = chunkAt.invoke(level, key.x(), key.z());
        if (chunk == null) {
            held.remove(key);
            return;
        }
        if (sectionsOf == null) {
            sectionsOf = chunk.getClass().getMethod("getSections");
        }
        Object[] sections = (Object[]) sectionsOf.invoke(chunk);
        Held before = held.get(key);
        boolean first = before == null || before.chunk() != chunk || before.sections().length != sections.length;
        Object[] kept = first ? new Object[sections.length] : before.sections();
        for (int at = 0; at < sections.length; at++) {
            Object states = states(sections[at]);
            if (first) {
                kept[at] = copy.invoke(states);
            } else if (!same(states, kept[at])) {
                Object now = copy.invoke(states);
                tell(key, world.getMinHeight() + at * 16, kept[at], now, feed);
                kept[at] = now;
            }
        }
        if (first) {
            held.put(key, new Held(chunk, kept));
        }
    }

    private Object states(Object section) throws ReflectiveOperationException {
        if (statesOf == null) {
            statesOf = section.getClass().getMethod("getStates");
        }
        Object states = statesOf.invoke(section);
        if (data == null) {
            copy = states.getClass().getMethod("copy");
            get = states.getClass().getMethod("get", int.class, int.class, int.class);
            Field found = states.getClass().getDeclaredField("data");
            found.setAccessible(true);
            storage = found.getType().getDeclaredMethod("storage");
            storage.setAccessible(true);
            raw = storage.getReturnType().getMethod("getRaw");
            bits = storage.getReturnType().getMethod("getBits");
            data = found;
        }
        return states;
    }

    private boolean same(Object one, Object other) throws ReflectiveOperationException {
        Object left = storage.invoke(data.get(one));
        Object right = storage.invoke(data.get(other));
        if (!bits.invoke(left).equals(bits.invoke(right))) {
            return false;
        }
        long[] cells = (long[]) raw.invoke(left);
        return Arrays.equals(cells, (long[]) raw.invoke(right)) && (cells.length > 0 || get.invoke(one, 0, 0, 0) == get.invoke(other, 0, 0, 0));
    }

    private void tell(Key key, int bottom, Object before, Object now, LiveFeed feed) throws ReflectiveOperationException {
        for (int at = 0; at < 4096; at++) {
            int x = at & 15;
            int y = at >> 8;
            int z = at >> 4 & 15;
            Object state = get.invoke(now, x, y, z);
            if (state != get.invoke(before, x, y, z)) {
                feed.seen(key.world(), key.x() * 16 + x, bottom + y, key.z() * 16 + z, state);
            }
        }
    }
}
