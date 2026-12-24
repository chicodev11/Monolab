package cc.mnlab.addon;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import io.papermc.paper.threadedregions.scheduler.ScheduledTask;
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
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BiConsumer;
import java.util.stream.Stream;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.Container;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.type.Bed;
import org.bukkit.block.data.type.Stairs;
import org.bukkit.block.data.type.TrapDoor;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;

final class Rollbacks {
    private static final int BATCH = 400;
    private static final int KEEP_JOBS = 20;
    private static final int SHOWN = 100;
    private static final long FRESH_MS = 30_000;
    private static final long STATE_MS = 400;

    interface Shown {
        void at(String world, int x, int y, int z, String state);
    }

    private record Edit(BlockData target, BlockData only, boolean joins) {
        boolean takes(BlockData now) {
            return only == null || now.matches(only) || only.getMaterial().isAir() && now.getMaterial().isAir();
        }

        boolean same(BlockData now) {
            return now.equals(target) || target.getMaterial().isAir() && now.getMaterial().isAir();
        }
    }

    private record Step(int x, int y, int z, String expected, String target, byte[] nbt, Edit edit) {}

    private record Goods(int x, int y, int z, String stack, int count) {}

    private record Batch(int chunkX, int chunkZ, List<Step> steps, List<Goods> goods) {}

    private final Plugin plugin;
    private final HistoryStore history;
    private final Path questions;
    private final Path folder;
    private final BlockLog log;
    private final BiConsumer<String, Throwable> warn;
    private final AtomicReference<Job> running = new AtomicReference<>();
    private ScheduledTask task;
    private volatile Shown shown = (world, x, y, z, state) -> {};

    Rollbacks(Plugin plugin, Path root, HistoryStore history, BlockLog log, BiConsumer<String, Throwable> warn) {
        this.plugin = plugin;
        this.history = history;
        this.questions = root.resolve("history");
        this.folder = root.resolve("rollback");
        this.log = log;
        this.warn = warn;
    }

    void shows(Shown next) {
        shown = next;
    }

    void start() {
        task = Bukkit.getAsyncScheduler().runAtFixedRate(plugin, ignored -> {
            check();
            questions();
        }, 250, 250, TimeUnit.MILLISECONDS);
    }

    void stop() {
        if (task != null) {
            task.cancel();
        }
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
        private World world;
        private JsonObject entry;
        private Path journal;
        private boolean items;
        private boolean mends;
        private List<Batch> batches = List.of();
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
            List<Step> steps = new ArrayList<>();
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
            NamespacedKey name = NamespacedKey.fromString(key);
            world = name == null ? null : Bukkit.getWorld(name);
            if (world == null) {
                throw new IllegalArgumentException("This world isn't loaded.");
            }
        }

        private void plan(JsonObject ask, List<Step> steps, List<Goods> goods) throws IOException {
            RollbackPlan.Box box = HistoryStore.box(ask);
            long from = number(ask, "from"), to = number(ask, "to");
            log.flush();
            RollbackPlan plan = new RollbackPlan();
            history.plan(plan, new RollbackPlan.Ask(text(ask, "world"), text(ask, "player"), from, to, box, items));
            full = plan.full();
            plan.steps().forEach(one -> steps.add(
                    new Step(one.spot().x(), one.spot().y(), one.spot().z(), one.expected(), one.target(), one.nbt(), null)));
            plan.goods().forEach(one -> goods.add(new Goods(one.spot().x(), one.spot().y(), one.spot().z(), one.stack(), one.count())));
        }

        private String edits(JsonObject ask, List<Step> steps) {
            String what = null;
            for (JsonElement each : ask.getAsJsonArray("edits")) {
                JsonObject one = each.getAsJsonObject();
                JsonArray area = one.getAsJsonArray("area");
                int[] at = new int[6];
                for (int side = 0; side < 6; side++) {
                    at[side] = area.get(side).getAsInt();
                }
                String name = text(one, "block");
                BlockData target = state(name);
                Edit edit = new Edit(target, text(one, "only").isEmpty() ? null : state(text(one, "only")), !name.contains("["));
                long size = (at[3] - at[0] + 1L) * (at[4] - at[1] + 1L) * (at[5] - at[2] + 1L);
                if (size <= 0 || steps.size() + size > RollbackPlan.MOST) {
                    throw new IllegalArgumentException("That is too many blocks at once.");
                }
                Step other = edit.joins() ? other(target, edit) : null;
                for (int y = at[1]; y <= at[4]; y++) {
                    for (int z = at[2]; z <= at[5]; z++) {
                        for (int x = at[0]; x <= at[3]; x++) {
                            steps.add(new Step(x, y, z, "", "", null, edit));
                            if (other != null) {
                                steps.add(new Step(x + other.x(), y + other.y(), z + other.z(), "", "", null, other.edit()));
                            }
                        }
                    }
                }
                String id = target.getMaterial().getKey().toString();
                what = what == null || what.equals(id) ? id : "";
            }
            return what == null ? "" : what;
        }

        private BlockData state(String name) {
            try {
                return Bukkit.createBlockData(name);
            } catch (IllegalArgumentException unknown) {
                throw new IllegalArgumentException("There is no block called " + name + " on this server.");
            }
        }

        private Step other(BlockData target, Edit edit) {
            BlockData twin = target.clone();
            if (twin instanceof Bed bed) {
                bed.setPart(Bed.Part.HEAD);
                return new Step(bed.getFacing().getModX(), 0, bed.getFacing().getModZ(), "", "", null, new Edit(bed, edit.only(), false));
            }
            if (twin instanceof Bisected half && !(twin instanceof Stairs) && !(twin instanceof TrapDoor)) {
                half.setHalf(Bisected.Half.TOP);
                return new Step(0, 1, 0, "", "", null, new Edit(half, edit.only(), false));
            }
            return null;
        }

        private void next() {
            if (running.get() != this) {
                return;
            }
            if (at >= batches.size()) {
                Bukkit.getAsyncScheduler().runNow(plugin, ignored -> finish());
                return;
            }
            Batch batch = batches.get(at++);
            world.getChunkAtAsync(batch.chunkX(), batch.chunkZ(), false).whenComplete((chunk, failed) -> {
                if (chunk == null) {
                    missing += batch.steps().size();
                    itemsLeft += batch.goods().stream().mapToInt(one -> Math.abs(one.count())).sum();
                    done += batch.steps().size() + batch.goods().size();
                    Bukkit.getAsyncScheduler().runNow(plugin, ignored -> next());
                    return;
                }
                Bukkit.getRegionScheduler().execute(plugin, world, batch.chunkX(), batch.chunkZ(), () -> {
                    StringBuilder kept = new StringBuilder();
                    List<Block> fresh = new ArrayList<>();
                    try {
                        batch.steps().forEach(one -> block(one, kept, fresh));
                        if (mends) {
                            BlockJoins.mend(fresh, block -> shown.at(block.getWorld().getKey().toString(), block.getX(), block.getY(), block.getZ(), block.getBlockData().getAsString()));
                        }
                        batch.goods().forEach(one -> goods(one, kept));
                    } catch (RuntimeException error) {
                        warn.accept("A rollback step failed.", error);
                    }
                    done += batch.steps().size() + batch.goods().size();
                    Bukkit.getAsyncScheduler().runNow(plugin, ignored -> {
                        keep(kept);
                        tell(false);
                        next();
                    });
                });
            });
        }

        private void edit(Step step, Block block, StringBuilder kept, List<Block> fresh) {
            BlockData was = block.getBlockData();
            if (!step.edit().takes(was) || step.edit().same(was)) {
                already++;
                return;
            }
            if (dry) {
                ready++;
                return;
            }
            byte[] saved = BlockKeep.save(block);
            String now = was.getAsString();
            String target = step.edit().target().getAsString();
            try {
                BlockKeep.put(block, step.edit().target(), null, true);
            } catch (Exception error) {
                missing++;
                warn.accept("Could not place a block.", error);
                return;
            }
            ready++;
            log.edited(block, now, target, saved);
            shown.at(world.getKey().toString(), step.x(), step.y(), step.z(), target);
            if (step.edit().joins()) {
                fresh.add(block);
            }
            keep(step, now, saved, target, kept);
        }

        private void keep(Step step, String now, byte[] saved, String target, StringBuilder kept) {
            kept.append(new Json()
                    .put("x", (long) step.x())
                    .put("y", (long) step.y())
                    .put("z", (long) step.z())
                    .put("b", now)
                    .put("n", saved == null ? null : Base64.getEncoder().encodeToString(saved))
                    .put("t", target)
                    .end()).append('\n');
        }

        private void block(Step step, StringBuilder kept, List<Block> fresh) {
            if (step.y() < world.getMinHeight() || step.y() >= world.getMaxHeight()) {
                missing++;
                return;
            }
            Block block = world.getBlockAt(step.x(), step.y(), step.z());
            if (step.edit() != null) {
                edit(step, block, kept, fresh);
                return;
            }
            String now = block.getBlockData().getAsString();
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
                    BlockData target;
                    try {
                        target = Bukkit.createBlockData(step.target());
                    } catch (IllegalArgumentException unknown) {
                        missing++;
                        return;
                    }
                    if (dry) {
                        ready++;
                        return;
                    }
                    byte[] saved = undo ? null : BlockKeep.save(block);
                    try {
                        BlockKeep.put(block, target, step.nbt(), items);
                    } catch (Exception error) {
                        missing++;
                        warn.accept("Could not put a block back.", error);
                        return;
                    }
                    ready++;
                    log.rolled(block, now, step.target());
                    shown.at(world.getKey().toString(), step.x(), step.y(), step.z(), step.target());
                    fresh.add(block);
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
            Block block = world.getBlockAt(one.x(), one.y(), one.z());
            if (!(block.getState(false) instanceof Container box)) {
                itemsLeft += wanted;
                return;
            }
            Inventory inside = box.getInventory();
            int moved = 0;
            try {
                ItemStack sample = ItemStack.deserializeBytes(Base64.getDecoder().decode(one.stack()));
                while (moved < wanted) {
                    int some = Math.min(wanted - moved, sample.getMaxStackSize());
                    ItemStack part = sample.asQuantity(some);
                    Map<Integer, ItemStack> rest = one.count() > 0 ? inside.addItem(part) : inside.removeItem(part);
                    int over = rest.values().stream().mapToInt(ItemStack::getAmount).sum();
                    moved += some - over;
                    if (over > 0) {
                        break;
                    }
                }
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

    private static List<Batch> split(List<Step> steps, List<Goods> goods, boolean goodsFirst) {
        Map<Long, List<Goods>> goodsBy = new LinkedHashMap<>();
        goods.forEach(one -> goodsBy.computeIfAbsent(chunk(one.x(), one.z()), key -> new ArrayList<>()).add(one));
        List<Batch> blocks = new ArrayList<>();
        for (boolean holding : new boolean[] {false, true}) {
            Map<Long, List<Step>> stepsBy = new LinkedHashMap<>();
            steps.stream().filter(one -> one.nbt() != null == holding)
                    .forEach(one -> stepsBy.computeIfAbsent(chunk(one.x(), one.z()), key -> new ArrayList<>()).add(one));
            stepsBy.forEach((key, all) -> {
                for (int at = 0; at < all.size(); at += BATCH) {
                    blocks.add(new Batch((int) (key >> 32), (int) (long) key, all.subList(at, Math.min(all.size(), at + BATCH)), List.of()));
                }
            });
        }
        List<Batch> chests = new ArrayList<>();
        goodsBy.forEach((key, all) -> {
            for (int at = 0; at < all.size(); at += BATCH) {
                chests.add(new Batch((int) (key >> 32), (int) (long) key, List.of(), all.subList(at, Math.min(all.size(), at + BATCH))));
            }
        });
        List<Batch> out = new ArrayList<>(goodsFirst ? chests : blocks);
        out.addAll(goodsFirst ? blocks : chests);
        return out;
    }

    private static long chunk(int x, int z) {
        return (long) (x >> 4) << 32 | (z >> 4) & 0xFFFFFFFFL;
    }

    private static void read(Path file, List<Step> steps, List<Goods> goods) throws IOException {
        Map<RollbackPlan.Spot, Step> first = new LinkedHashMap<>();
        for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
            try {
                JsonObject one = JsonParser.parseString(line).getAsJsonObject();
                int x = one.get("x").getAsInt(), y = one.get("y").getAsInt(), z = one.get("z").getAsInt();
                if (one.has("s")) {
                    goods.add(new Goods(x, y, z, text(one, "s"), -one.get("c").getAsInt()));
                } else {
                    RollbackPlan.Spot spot = new RollbackPlan.Spot(x, y, z);
                    Step was = first.get(spot);
                    first.put(spot, was == null
                            ? new Step(x, y, z, text(one, "t"), text(one, "b"), one.has("n") ? Base64.getDecoder().decode(text(one, "n")) : null, null)
                            : new Step(x, y, z, text(one, "t"), was.target(), was.nbt(), null));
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
