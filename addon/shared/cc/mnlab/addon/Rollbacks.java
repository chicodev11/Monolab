package cc.mnlab.addon;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BiConsumer;
import java.util.function.Predicate;
import java.util.stream.Stream;

final class Rollbacks<T> {
    private static final int BATCH = 400;
    private static final int KEEP_JOBS = 20;
    private static final int SHOWN = 100;
    private static final long FRESH_MS = 30_000;
    private static final long STATE_MS = 400;

    private record Edit<T>(T target, Predicate<T> only, boolean joins) {}

    private record Step<T>(int x, int y, int z, String expected, String target, byte[] nbt, Edit<T> edit) {}

    private record Goods(int x, int y, int z, String stack, int count) {}

    private record Batch<T>(int chunkX, int chunkZ, List<Step<T>> steps, List<Goods> goods) {}

    private final Land.World<T> lands;
    private final HistoryStore history;
    private final Path questions;
    private final Path folder;
    private final BlockBook log;
    private final BiConsumer<String, Throwable> warn;
    private final AtomicReference<Job> running = new AtomicReference<>();
    private volatile Land.Shown shown = (world, x, y, z, state) -> {};

    Rollbacks(Land.World<T> lands, Path root, HistoryStore history, BlockBook log, BiConsumer<String, Throwable> warn) {
        this.lands = lands;
        this.history = history;
        this.questions = root.resolve("history");
        this.folder = root.resolve("rollback");
        this.log = log;
        this.warn = warn;
    }

    void shows(Land.Shown next) {
        shown = next;
    }

    void start() {
        lands.every(() -> {
            check();
            questions();
        });
    }

    void stop() {
        lands.halt();
        Job job = running.getAndSet(null);
        if (job != null) {
            job.save(true);
        }
    }

    private void questions() {
        if (!Files.isDirectory(questions)) {
            return;
        }
        List<Path> all;
        try (Stream<Path> found = Files.list(questions)) {
            all = found.toList();
        } catch (IOException error) {
            return;
        }
        for (Path one : all) {
            String name = one.getFileName().toString();
            try {
                if (System.currentTimeMillis() - Files.getLastModifiedTime(one).toMillis() > FRESH_MS) {
                    Files.deleteIfExists(one);
                } else if (name.matches("ask-[0-9]+\\.json")) {
                    JsonObject ask = JsonParser.parseString(Files.readString(one, StandardCharsets.UTF_8)).getAsJsonObject();
                    Files.deleteIfExists(one);
                    log.flush();
                    replace(questions, name.replace("ask-", "answer-"), history.day(ask).toString());
                }
            } catch (IOException | RuntimeException unfinished) {
                continue;
            } catch (SQLException error) {
                warn.accept("Could not search the block history.", error);
            }
        }
    }

    private void check() {
        Path file = folder.resolve("ask.json");
        if (!Files.isRegularFile(file)) {
            return;
        }
        JsonObject ask;
        try {
            if (System.currentTimeMillis() - Files.getLastModifiedTime(file).toMillis() > FRESH_MS) {
                Files.deleteIfExists(file);
                return;
            }
            ask = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonObject();
            Files.deleteIfExists(file);
        } catch (IOException | RuntimeException unfinished) {
            return;
        }
        long nonce = number(ask, "nonce");
        Job job = new Job(nonce, text(ask, "action"));
        if (!running.compareAndSet(null, job)) {
            answer(nonce, "error", 0, 0, null, "The add-on is still changing other blocks.");
            return;
        }
        try {
            job.begin(ask);
        } catch (IOException | RuntimeException failed) {
            job.fail(failed.getMessage() == null ? failed.toString() : failed.getMessage());
        }
    }

    private final class Job {
        private final long nonce;
        private final String action;
        private final boolean dry;
        private final boolean undo;
        private Land<T> world;
        private JsonObject entry;
        private Path journal;
        private boolean items;
        private boolean mends;
        private List<Batch<T>> batches = List.of();
        private int at;
        private int done;
        private int total;
        private int ready;
        private int already;
        private int changed;
        private int missing;
        private int itemsMoved;
        private int itemsLeft;
        private long toldAt;
        private boolean full;
        private final JsonArray skipped = new JsonArray();

        Job(long nonce, String action) {
            this.nonce = nonce;
            this.action = action;
            this.dry = "preview".equals(action) || "edit-preview".equals(action);
            this.undo = "undo".equals(action);
        }

        void begin(JsonObject ask) throws IOException {
            List<Step<T>> steps = new ArrayList<>();
            List<Goods> goods = new ArrayList<>();
            if (undo) {
                String id = text(ask, "id");
                entry = jobs().stream().filter(one -> text(one, "id").equals(id)).findFirst().orElse(null);
                if (entry == null || !id.matches("[0-9]+")) {
                    throw new IllegalArgumentException("That rollback isn't on the server anymore.");
                }
                if (entry.has("undone") && entry.get("undone").getAsBoolean()) {
                    throw new IllegalArgumentException("That rollback was already undone.");
                }
                items = true;
                mends = "edit".equals(text(entry, "kind"));
                read(folder.resolve(id + ".jsonl"), steps, goods);
                find(text(entry, "world"));
            } else if ("preview".equals(action) || "apply".equals(action)) {
                find(text(ask, "world"));
                items = ask.has("items") && ask.get("items").getAsBoolean();
                plan(ask, steps, goods);
                if (!dry) {
                    journal = folder.resolve(nonce + ".jsonl");
                    Files.createDirectories(folder);
                    Files.writeString(journal, "", StandardCharsets.UTF_8);
                    entry = new JsonObject();
                    entry.addProperty("id", String.valueOf(nonce));
                    entry.addProperty("at", System.currentTimeMillis());
                    entry.addProperty("by", text(ask, "by"));
                    entry.addProperty("world", text(ask, "world"));
                    entry.addProperty("player", text(ask, "player"));
                    entry.addProperty("from", number(ask, "from"));
                    entry.addProperty("to", number(ask, "to"));
                    save(true);
                }
            } else if ("edit".equals(action) || "edit-preview".equals(action)) {
                find(text(ask, "world"));
                items = true;
                mends = true;
                String what = edits(ask, steps);
                if (!dry) {
                    journal = folder.resolve(nonce + ".jsonl");
                    Files.createDirectories(folder);
                    Files.writeString(journal, "", StandardCharsets.UTF_8);
                    entry = new JsonObject();
                    entry.addProperty("id", String.valueOf(nonce));
                    entry.addProperty("kind", "edit");
                    entry.addProperty("what", what);
                    entry.addProperty("at", System.currentTimeMillis());
                    entry.addProperty("by", text(ask, "by"));
                    entry.addProperty("world", text(ask, "world"));
                    save(true);
                }
            } else {
                throw new IllegalArgumentException("The add-on doesn't know this request.");
            }
            batches = split(steps, goods, undo);
            total = steps.size() + goods.size();
            tell(true);
            next();
        }

        private void find(String key) {
            world = lands.find(key);
            if (world == null) {
                throw new IllegalArgumentException("This world isn't loaded.");
            }
        }

        private void plan(JsonObject ask, List<Step<T>> steps, List<Goods> goods) throws IOException {
            RollbackPlan.Box box = HistoryStore.box(ask);
            long from = number(ask, "from"), to = number(ask, "to");
            log.flush();
            RollbackPlan plan = new RollbackPlan();
            history.plan(plan, new RollbackPlan.Ask(text(ask, "world"), text(ask, "player"), from, to, box, items));
            full = plan.full();
            plan.steps().forEach(one -> steps.add(
                    new Step<>(one.spot().x(), one.spot().y(), one.spot().z(), one.expected(), one.target(), one.nbt(), null)));
            plan.goods().forEach(one -> goods.add(new Goods(one.spot().x(), one.spot().y(), one.spot().z(), one.stack(), one.count())));
        }

        private String edits(JsonObject ask, List<Step<T>> steps) {
            String what = null;
            for (JsonElement each : ask.getAsJsonArray("edits")) {
                JsonObject one = each.getAsJsonObject();
                JsonArray area = one.getAsJsonArray("area");
                int[] at = new int[6];
                for (int side = 0; side < 6; side++) {
                    at[side] = area.get(side).getAsInt();
                }
                String name = text(one, "block");
                T target = world.parse(name);
                Edit<T> edit = new Edit<>(target, text(one, "only").isEmpty() ? null : world.filter(text(one, "only")), !name.contains("["));
                long size = (at[3] - at[0] + 1L) * (at[4] - at[1] + 1L) * (at[5] - at[2] + 1L);
                if (size <= 0 || steps.size() + size > RollbackPlan.MOST) {
                    throw new IllegalArgumentException("That is too many blocks at once.");
                }
                Land.Twin<T> other = edit.joins() ? world.twin(target) : null;
                for (int y = at[1]; y <= at[4]; y++) {
                    for (int z = at[2]; z <= at[5]; z++) {
                        for (int x = at[0]; x <= at[3]; x++) {
                            steps.add(new Step<>(x, y, z, "", "", null, edit));
                            if (other != null) {
                                steps.add(new Step<>(x + other.x(), y + other.y(), z + other.z(), "", "", null, new Edit<>(other.state(), edit.only(), false)));
                            }
                        }
                    }
                }
                String id = world.id(target);
                what = what == null || what.equals(id) ? id : "";
            }
            return what == null ? "" : what;
        }

        private void next() {
            if (running.get() != this) {
                return;
            }
            if (at >= batches.size()) {
                lands.apart(this::finish);
                return;
            }
            Batch<T> batch = batches.get(at++);
            world.at(batch.chunkX(), batch.chunkZ(), () -> {
                StringBuilder kept = new StringBuilder();
                List<Land.Spot> fresh = new ArrayList<>();
                try {
                    batch.steps().forEach(one -> block(one, kept, fresh));
                    if (mends) {
                        world.mend(fresh, shown);
                    }
                    batch.goods().forEach(one -> goods(one, kept));
                } catch (RuntimeException error) {
                    warn.accept("A rollback step failed.", error);
                }
                done += batch.steps().size() + batch.goods().size();
                lands.apart(() -> {
                    keep(kept);
                    tell(false);
                    next();
                });
            }, () -> {
                missing += batch.steps().size();
                itemsLeft += batch.goods().stream().mapToInt(one -> Math.abs(one.count())).sum();
                done += batch.steps().size() + batch.goods().size();
                lands.apart(this::next);
            });
        }

        private void edit(Step<T> step, StringBuilder kept, List<Land.Spot> fresh) {
            T was = world.now(step.x(), step.y(), step.z());
            Edit<T> edit = step.edit();
            boolean same = was.equals(edit.target()) || world.air(was) && world.air(edit.target());
            if (same || edit.only() != null && !edit.only().test(was)) {
                already++;
                return;
            }
            if (dry) {
                ready++;
                return;
            }
            byte[] saved = world.save(step.x(), step.y(), step.z());
            String now = world.text(was);
            String target = world.text(edit.target());
            try {
                world.put(step.x(), step.y(), step.z(), edit.target(), null, true);
            } catch (Exception error) {
                missing++;
                warn.accept("Could not place a block.", error);
                return;
            }
            ready++;
            log.edited(world.key(), step.x(), step.y(), step.z(), now, target, saved);
            shown.at(world.key(), step.x(), step.y(), step.z(), target);
            if (edit.joins()) {
                fresh.add(new Land.Spot(step.x(), step.y(), step.z()));
            }
            keep(step, now, saved, target, kept);
        }

        private void keep(Step<T> step, String now, byte[] saved, String target, StringBuilder kept) {
            kept.append(new Json()
                    .put("x", (long) step.x())
                    .put("y", (long) step.y())
                    .put("z", (long) step.z())
                    .put("b", now)
                    .put("n", saved == null ? null : Base64.getEncoder().encodeToString(saved))
                    .put("t", target)
                    .end()).append('\n');
        }

        private void block(Step<T> step, StringBuilder kept, List<Land.Spot> fresh) {
            if (step.y() < world.bottom() || step.y() >= world.top()) {
                missing++;
                return;
            }
            if (step.edit() != null) {
                edit(step, kept, fresh);
                return;
            }
            String now = world.text(world.now(step.x(), step.y(), step.z()));
            switch (RollbackPlan.fit(now, step.expected(), step.target())) {
                case ALREADY -> already++;
                case CHANGED -> {
                    changed++;
                    if (skipped.size() < SHOWN) {
                        JsonObject one = new JsonObject();
                        one.addProperty("x", step.x());
                        one.addProperty("y", step.y());
                        one.addProperty("z", step.z());
                        one.addProperty("now", now);
                        one.addProperty("target", step.target());
                        skipped.add(one);
                    }
                }
                case READY -> {
                    T target;
                    try {
                        target = world.parse(step.target());
                    } catch (IllegalArgumentException unknown) {
                        missing++;
                        return;
                    }
                    if (dry) {
                        ready++;
                        return;
                    }
                    byte[] saved = undo ? null : world.save(step.x(), step.y(), step.z());
                    try {
                        world.put(step.x(), step.y(), step.z(), target, step.nbt(), items);
                    } catch (Exception error) {
                        missing++;
                        warn.accept("Could not put a block back.", error);
                        return;
                    }
                    ready++;
                    log.rolled(world.key(), step.x(), step.y(), step.z(), now, step.target());
                    shown.at(world.key(), step.x(), step.y(), step.z(), step.target());
                    fresh.add(new Land.Spot(step.x(), step.y(), step.z()));
                    if (!undo) {
                        keep(step, now, saved, step.target(), kept);
                    }
                }
            }
        }

        private void goods(Goods one, StringBuilder kept) {
            int wanted = Math.abs(one.count());
            if (dry) {
                itemsMoved += wanted;
                return;
            }
            int moved = 0;
            try {
                moved = world.goods(one.x(), one.y(), one.z(), one.stack(), one.count());
            } catch (RuntimeException unknown) {
                warn.accept("Could not read a recorded item.", unknown);
            }
            itemsMoved += moved;
            itemsLeft += wanted - moved;
            if (moved > 0 && !undo) {
                kept.append(new Json()
                        .put("x", (long) one.x())
                        .put("y", (long) one.y())
                        .put("z", (long) one.z())
                        .put("s", one.stack())
                        .put("c", (long) (one.count() > 0 ? moved : -moved))
                        .end()).append('\n');
            }
        }

        private void keep(StringBuilder kept) {
            if (journal == null || kept.isEmpty()) {
                return;
            }
            try {
                Files.writeString(journal, kept, StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            } catch (IOException error) {
                warn.accept("Could not write the rollback journal.", error);
            }
        }

        private void finish() {
            if (undo) {
                entry.addProperty("undone", true);
            }
            if (!dry) {
                save(false);
            }
            answer(nonce, "done", total, total, result(), null);
            running.compareAndSet(this, null);
        }

        void fail(String why) {
            answer(nonce, "error", done, total, null, why);
            running.compareAndSet(this, null);
        }

        private JsonObject result() {
            JsonObject out = new JsonObject();
            out.addProperty("ready", ready);
            out.addProperty("already", already);
            out.addProperty("changed", changed);
            out.addProperty("missing", missing);
            out.addProperty("items", itemsMoved);
            out.addProperty("itemsLeft", itemsLeft);
            out.addProperty("full", full);
            out.add("skipped", skipped);
            if (entry != null) {
                out.addProperty("id", text(entry, "id"));
            }
            return out;
        }

        private void tell(boolean force) {
            long now = System.currentTimeMillis();
            if (force || now - toldAt >= STATE_MS) {
                toldAt = now;
                answer(nonce, "working", done, total, null, null);
            }
        }

        void save(boolean partial) {
            if (entry == null) {
                return;
            }
            if (!undo) {
                entry.addProperty("blocks", ready);
                entry.addProperty("items", itemsMoved);
                entry.addProperty("partial", partial);
            }
            String id = text(entry, "id");
            List<JsonObject> all = new ArrayList<>(jobs());
            int was = -1;
            for (int one = 0; one < all.size(); one++) {
                if (text(all.get(one), "id").equals(id)) {
                    was = one;
                }
            }
            if (was >= 0) {
                all.set(was, entry);
            } else {
                all.addFirst(entry);
            }
            while (all.size() > KEEP_JOBS) {
                JsonObject old = all.removeLast();
                try {
                    Files.deleteIfExists(folder.resolve(text(old, "id") + ".jsonl"));
                } catch (IOException error) {
                    warn.accept("Could not delete an old rollback journal.", error);
                }
            }
            JsonArray out = new JsonArray();
            all.forEach(out::add);
            replace(folder, "jobs.json", out.toString());
        }
    }

    private static <T> List<Batch<T>> split(List<Step<T>> steps, List<Goods> goods, boolean goodsFirst) {
        Map<Long, List<Goods>> goodsBy = new LinkedHashMap<>();
        goods.forEach(one -> goodsBy.computeIfAbsent(chunk(one.x(), one.z()), key -> new ArrayList<>()).add(one));
        List<Batch<T>> blocks = new ArrayList<>();
        for (boolean holding : new boolean[] {false, true}) {
            Map<Long, List<Step<T>>> stepsBy = new LinkedHashMap<>();
            steps.stream().filter(one -> one.nbt() != null == holding)
                    .forEach(one -> stepsBy.computeIfAbsent(chunk(one.x(), one.z()), key -> new ArrayList<>()).add(one));
            stepsBy.forEach((key, all) -> {
                for (int at = 0; at < all.size(); at += BATCH) {
                    blocks.add(new Batch<>((int) (key >> 32), (int) (long) key, all.subList(at, Math.min(all.size(), at + BATCH)), List.of()));
                }
            });
        }
        List<Batch<T>> chests = new ArrayList<>();
        goodsBy.forEach((key, all) -> {
            for (int at = 0; at < all.size(); at += BATCH) {
                chests.add(new Batch<>((int) (key >> 32), (int) (long) key, List.of(), all.subList(at, Math.min(all.size(), at + BATCH))));
            }
        });
        List<Batch<T>> out = new ArrayList<>(goodsFirst ? chests : blocks);
        out.addAll(goodsFirst ? blocks : chests);
        return out;
    }

    private static long chunk(int x, int z) {
        return (long) (x >> 4) << 32 | (z >> 4) & 0xFFFFFFFFL;
    }

    private static <T> void read(Path file, List<Step<T>> steps, List<Goods> goods) throws IOException {
        Map<RollbackPlan.Spot, Step<T>> first = new LinkedHashMap<>();
        for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
            try {
                JsonObject one = JsonParser.parseString(line).getAsJsonObject();
                int x = one.get("x").getAsInt(), y = one.get("y").getAsInt(), z = one.get("z").getAsInt();
                if (one.has("s")) {
                    goods.add(new Goods(x, y, z, text(one, "s"), -one.get("c").getAsInt()));
                } else {
                    RollbackPlan.Spot spot = new RollbackPlan.Spot(x, y, z);
                    Step<T> was = first.get(spot);
                    first.put(spot, was == null
                            ? new Step<>(x, y, z, text(one, "t"), text(one, "b"), one.has("n") ? Base64.getDecoder().decode(text(one, "n")) : null, null)
                            : new Step<>(x, y, z, text(one, "t"), was.target(), was.nbt(), null));
                }
            } catch (RuntimeException broken) {
                continue;
            }
        }
        steps.addAll(first.values());
    }

    private List<JsonObject> jobs() {
        List<JsonObject> out = new ArrayList<>();
        Path file = folder.resolve("jobs.json");
        if (Files.isRegularFile(file)) {
            try {
                for (JsonElement one : JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonArray()) {
                    out.add(one.getAsJsonObject());
                }
            } catch (IOException | RuntimeException broken) {
                warn.accept("Could not read the list of rollbacks.", broken);
            }
        }
        return out;
    }

    private void answer(long nonce, String step, int done, int total, JsonObject result, String error) {
        JsonObject out = new JsonObject();
        out.addProperty("nonce", nonce);
        out.addProperty("step", step);
        out.addProperty("done", done);
        out.addProperty("total", total);
        if (result != null) {
            out.add("result", result);
        }
        if (error != null) {
            out.addProperty("error", error);
        }
        replace(folder, "state.json", out.toString());
    }

    private synchronized void replace(Path folder, String name, String text) {
        try {
            Files.createDirectories(folder);
            Path temp = folder.resolve(name + ".tmp");
            Files.writeString(temp, text, StandardCharsets.UTF_8);
            try {
                Files.move(temp, folder.resolve(name), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException busy) {
                Files.writeString(folder.resolve(name), text, StandardCharsets.UTF_8);
            }
        } catch (IOException error) {
            warn.accept("Could not write the rollback state.", error);
        }
    }

    private static String text(JsonObject from, String key) {
        return from.has(key) && from.get(key).isJsonPrimitive() ? from.get(key).getAsString() : "";
    }

    private static long number(JsonObject from, String key) {
        return from.has(key) ? from.get(key).getAsLong() : 0;
    }
}
