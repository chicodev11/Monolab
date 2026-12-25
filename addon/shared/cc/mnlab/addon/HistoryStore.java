package cc.mnlab.addon;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiConsumer;
import java.util.stream.Stream;

final class HistoryStore {
    static final List<String> ACTIONS = List.of("break", "place", "explode", "burn", "change", "rollback");
    private static final int SEQ_BITS = 12;
    private static final int MOST_CHUNKS = 1024;
    private static final long DAY_MS = 86_400_000L;
    private static final int KEEP_DAYS = 30;

    record Who(String name, String uuid) {}

    record BlockRow(long at, Who who, String world, int x, int y, int z, String action, String from, String to, byte[] nbt) {}

    record ItemRow(long at, Who who, String world, int x, int y, int z, boolean taken, int amount, String item, String box, byte[] stack) {}

    interface Source {
        Connection open(String url) throws SQLException, ReflectiveOperationException, IOException;
    }

    private final Path file;
    private final Source source;
    private final BiConsumer<String, Throwable> warn;
    private final Map<String, Long> worlds = new HashMap<>();
    private final Map<Who, Long> people = new HashMap<>();
    private final Map<String, Long> texts = new HashMap<>();
    private final Map<String, Long> stacks = new HashMap<>();
    private Connection writer;
    private Connection reader;
    private long lastBlock;
    private long lastItem;

    HistoryStore(Path folder, Source source, BiConsumer<String, Throwable> warn) {
        this.file = folder.resolve("history.db");
        this.source = source;
        this.warn = warn;
    }

    synchronized boolean open() {
        try {
            Files.createDirectories(file.getParent());
            writer = source.open("jdbc:sqlite:" + file.toAbsolutePath());
            try (Statement run = writer.createStatement(); InputStream schema = HistoryStore.class.getResourceAsStream("/history.sql")) {
                run.execute("PRAGMA auto_vacuum = INCREMENTAL");
                run.execute("PRAGMA journal_mode = WAL");
                run.execute("PRAGMA synchronous = NORMAL");
                run.execute("PRAGMA busy_timeout = 5000");
                for (String one : new String(schema.readAllBytes(), StandardCharsets.UTF_8).split(";")) {
                    if (!one.isBlank()) {
                        run.execute(one);
                    }
                }
                lastBlock = newest(run, "blocks");
                lastItem = newest(run, "items");
            }
            writer.setAutoCommit(false);
            reader = source.open("jdbc:sqlite:" + file.toAbsolutePath());
            try (Statement run = reader.createStatement()) {
                run.execute("PRAGMA busy_timeout = 5000");
                run.execute("PRAGMA query_only = ON");
            }
            return true;
        } catch (ReflectiveOperationException | IOException | SQLException | LinkageError error) {
            warn.accept("Could not open the block history.", error);
            close();
            return false;
        }
    }

    private static long newest(Statement run, String table) throws SQLException {
        try (ResultSet found = run.executeQuery("SELECT max(id) FROM " + table)) {
            return found.next() ? found.getLong(1) : 0;
        }
    }

    void close() {
        synchronized (this) {
            shut(writer);
            writer = null;
        }
        synchronized (file) {
            shut(reader);
            reader = null;
        }
    }

    private void shut(Connection one) {
        if (one != null) {
            try {
                one.close();
            } catch (SQLException error) {
                warn.accept("Could not close the block history.", error);
            }
        }
    }

    synchronized void write(List<BlockRow> blocks, List<ItemRow> items) {
        if (writer == null || blocks.isEmpty() && items.isEmpty()) {
            return;
        }
        long blockWas = lastBlock, itemWas = lastItem;
        try {
            try (PreparedStatement add = writer.prepareStatement("INSERT INTO blocks VALUES (?,?,?,?,?,?,?,?,?,?,?)")) {
                for (BlockRow one : blocks) {
                    lastBlock = Math.max(one.at() << SEQ_BITS, lastBlock + 1);
                    place(add, lastBlock, one.world(), one.who(), one.x(), one.y(), one.z());
                    add.setInt(8, ACTIONS.indexOf(one.action()));
                    add.setLong(9, text(one.from()));
                    add.setLong(10, text(one.to()));
                    add.setBytes(11, one.nbt());
                    add.addBatch();
                }
                add.executeBatch();
            }
            try (PreparedStatement add = writer.prepareStatement("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")) {
                for (ItemRow one : items) {
                    lastItem = Math.max(one.at() << SEQ_BITS, lastItem + 1);
                    place(add, lastItem, one.world(), one.who(), one.x(), one.y(), one.z());
                    add.setInt(8, one.taken() ? 1 : 0);
                    add.setInt(9, one.amount());
                    add.setLong(10, text(one.item()));
                    add.setLong(11, text(one.box()));
                    add.setLong(12, stack(one.stack()));
                    add.addBatch();
                }
                add.executeBatch();
            }
            writer.commit();
        } catch (SQLException error) {
            warn.accept("Could not write the block history.", error);
            lastBlock = blockWas;
            lastItem = itemWas;
            worlds.clear();
            people.clear();
            texts.clear();
            stacks.clear();
            try {
                writer.rollback();
            } catch (SQLException again) {
                warn.accept("Could not undo a block history write.", again);
            }
        }
    }

    private void place(PreparedStatement add, long id, String world, Who who, int x, int y, int z) throws SQLException {
        add.setLong(1, id);
        add.setLong(2, idOf(worlds, world, "worlds", "name", world));
        add.setLong(3, chunk(x >> 4, z >> 4));
        add.setLong(4, who(who));
        add.setInt(5, x);
        add.setInt(6, y);
        add.setInt(7, z);
    }

    static long chunk(int x, int z) {
        return (x & 0x3FFFFFL) << 22 | z & 0x3FFFFFL;
    }

    private long who(Who who) throws SQLException {
        Long known = people.get(who);
        if (known != null) {
            return known;
        }
        try (PreparedStatement add = writer.prepareStatement("INSERT OR IGNORE INTO people (name, uuid) VALUES (?,?)");
                PreparedStatement find = writer.prepareStatement("SELECT id FROM people WHERE name = ? AND uuid = ?")) {
            for (PreparedStatement one : List.of(add, find)) {
                one.setString(1, who.name());
                one.setString(2, who.uuid());
            }
            add.executeUpdate();
            return keep(people, who, find);
        }
    }

    private long text(String text) throws SQLException {
        return idOf(texts, text, "texts", "text", text);
    }

    private long stack(byte[] stack) throws SQLException {
        return idOf(stacks, Base64.getEncoder().encodeToString(stack), "stacks", "data", stack);
    }

    private <K> long idOf(Map<K, Long> cache, K key, String table, String column, Object value) throws SQLException {
        Long known = cache.get(key);
        if (known != null) {
            return known;
        }
        try (PreparedStatement add = writer.prepareStatement("INSERT OR IGNORE INTO " + table + " (" + column + ") VALUES (?)");
                PreparedStatement find = writer.prepareStatement("SELECT id FROM " + table + " WHERE " + column + " = ?")) {
            add.setObject(1, value);
            add.executeUpdate();
            find.setObject(1, value);
            return keep(cache, key, find);
        }
    }

    private static <K> long keep(Map<K, Long> cache, K key, PreparedStatement find) throws SQLException {
        try (ResultSet found = find.executeQuery()) {
            if (!found.next()) {
                throw new SQLException("A name was not saved.");
            }
            long id = found.getLong(1);
            if (cache.size() > 50_000) {
                cache.clear();
            }
            cache.put(key, id);
            return id;
        }
    }

    synchronized void sweep() {
        if (writer == null) {
            return;
        }
        long oldest = System.currentTimeMillis() - KEEP_DAYS * DAY_MS << SEQ_BITS;
        try (Statement run = writer.createStatement()) {
            run.executeUpdate("DELETE FROM blocks WHERE id < " + oldest);
            run.executeUpdate("DELETE FROM items WHERE id < " + oldest);
            writer.commit();
            writer.setAutoCommit(true);
            run.execute("PRAGMA incremental_vacuum(20000)");
            run.execute("PRAGMA optimize");
        } catch (SQLException error) {
            warn.accept("Could not delete old block history.", error);
        } finally {
            try {
                writer.setAutoCommit(false);
            } catch (SQLException error) {
                warn.accept("Could not go on with the block history.", error);
            }
        }
    }

    private static String where(long from, long to, String player, RollbackPlan.Box box) {
        StringBuilder out = new StringBuilder(" WHERE b.id BETWEEN " + (from << SEQ_BITS) + " AND " + ((to + 1 << SEQ_BITS) - 1));
        if (!player.isEmpty()) {
            out.append(" AND b.who IN (SELECT id FROM people WHERE name = ?)");
        }
        if (box != null) {
            long wide = (box.x1() >> 4) - (long) (box.x0() >> 4) + 1, deep = (box.z1() >> 4) - (long) (box.z0() >> 4) + 1;
            if (wide * deep <= MOST_CHUNKS) {
                List<String> all = new ArrayList<>();
                for (int x = box.x0() >> 4; x <= box.x1() >> 4; x++) {
                    for (int z = box.z0() >> 4; z <= box.z1() >> 4; z++) {
                        all.add(String.valueOf(chunk(x, z)));
                    }
                }
                out.append(player.isEmpty() ? " AND b.chunk IN (" : " AND +b.chunk IN (").append(String.join(",", all)).append(')');
            }
            out.append(" AND b.x BETWEEN ").append(box.x0()).append(" AND ").append(box.x1())
                    .append(" AND b.y BETWEEN ").append(box.y0()).append(" AND ").append(box.y1())
                    .append(" AND b.z BETWEEN ").append(box.z0()).append(" AND ").append(box.z1());
        }
        return out.toString();
    }

    void plan(RollbackPlan plan, RollbackPlan.Ask ask) throws IOException {
        synchronized (file) {
            String tail = where(ask.from(), ask.to(), ask.player(), ask.box()) + " AND b.world = (SELECT id FROM worlds WHERE name = ?) ORDER BY b.id";
            try {
                if (reader == null) {
                    throw new IOException("The block history isn't open.");
                }
                try (PreparedStatement run = reader.prepareStatement(
                        "SELECT b.x, b.y, b.z, a.text, c.text, b.nbt FROM blocks b LEFT JOIN texts a ON a.id = b.was LEFT JOIN texts c ON c.id = b.now"
                                + tail.replace(" ORDER", " AND b.act < 5 ORDER"))) {
                    bind(run, ask);
                    try (ResultSet row = run.executeQuery()) {
                        while (row.next()) {
                            plan.block(row.getInt(1), row.getInt(2), row.getInt(3), row.getString(4), row.getString(5), row.getBytes(6));
                        }
                    }
                }
                if (!ask.items()) {
                    return;
                }
                try (PreparedStatement run = reader.prepareStatement(
                        "SELECT b.x, b.y, b.z, b.act, b.amount, s.data FROM items b LEFT JOIN stacks s ON s.id = b.stack" + tail)) {
                    bind(run, ask);
                    try (ResultSet row = run.executeQuery()) {
                        while (row.next()) {
                            int amount = row.getInt(5);
                            plan.item(row.getInt(1), row.getInt(2), row.getInt(3), Base64.getEncoder().encodeToString(row.getBytes(6)),
                                    row.getInt(4) == 1 ? amount : -amount);
                        }
                    }
                }
            } catch (SQLException error) {
                throw new IOException("Could not read the block history.", error);
            }
        }
    }

    private static void bind(PreparedStatement run, RollbackPlan.Ask ask) throws SQLException {
        int at = 1;
        if (!ask.player().isEmpty()) {
            run.setString(at++, ask.player());
        }
        run.setString(at, ask.world());
    }

    JsonObject day(JsonObject ask) throws SQLException {
        synchronized (file) {
            if (reader == null) {
                throw new SQLException("The block history isn't open.");
            }
            String table = ask.get("items").getAsBoolean() ? "items" : "blocks";
            long offset = ask.get("offset").getAsLong(), wanted = ask.get("day").getAsLong();
            int limit = Math.min(ask.get("limit").getAsInt(), 50_000);
            String player = ask.get("player").getAsString(), world = ask.get("world").getAsString();
            RollbackPlan.Box box = box(ask);
            JsonObject out = new JsonObject();
            JsonArray days = new JsonArray(), names = new JsonArray(), rows = new JsonArray(), words = new JsonArray();
            long day = -1;
            try (Statement run = reader.createStatement()) {
                long first, last;
                try (ResultSet found = run.executeQuery("SELECT (SELECT min(id) FROM " + table + "), (SELECT max(id) FROM " + table + ")")) {
                    found.next();
                    first = Math.floorDiv((found.getLong(1) >> SEQ_BITS) + offset, DAY_MS);
                    last = found.getObject(2) == null ? first - 1 : Math.floorDiv((found.getLong(2) >> SEQ_BITS) + offset, DAY_MS);
                }
                for (long one = last; one >= first && days.size() < KEEP_DAYS + 2; one--) {
                    try (ResultSet found = run.executeQuery("SELECT 1 FROM " + table + " b" + dayWhere(one, offset) + " LIMIT 1")) {
                        if (found.next()) {
                            days.add(one);
                            if (day < 0 || one == wanted) {
                                day = one;
                            }
                        }
                    }
                }
                if (day >= 0) {
                    try (ResultSet found = run.executeQuery("SELECT DISTINCT p.name FROM people p WHERE EXISTS (SELECT 1 FROM " + table + " b"
                            + dayWhere(day, offset) + " AND b.who = p.id)")) {
                        while (found.next()) {
                            names.add(found.getString(1));
                        }
                    }
                }
            }
            if (day >= 0) {
                Map<String, Integer> known = new LinkedHashMap<>();
                String sql = "SELECT b.id, p.name, p.uuid, w.name, b.x, b.y, b.z, b.act, a.text, c.text" + ("items".equals(table) ? ", b.amount" : ", 0")
                        + " FROM " + table + " b LEFT JOIN people p ON p.id = b.who LEFT JOIN worlds w ON w.id = b.world"
                        + " LEFT JOIN texts a ON a.id = b.was LEFT JOIN texts c ON c.id = b.now"
                        + where(day * DAY_MS - offset, (day + 1) * DAY_MS - offset - 1, player, box)
                        + (world.isEmpty() ? "" : " AND b.world = (SELECT id FROM worlds WHERE name = ?)")
                        + " ORDER BY b.id DESC LIMIT " + (limit + 1);
                try (PreparedStatement run = reader.prepareStatement(sql)) {
                    int at = 1;
                    if (!player.isEmpty()) {
                        run.setString(at++, player);
                    }
                    if (!world.isEmpty()) {
                        run.setString(at, world);
                    }
                    try (ResultSet row = run.executeQuery()) {
                        while (row.next()) {
                            JsonArray one = new JsonArray();
                            one.add(row.getLong(1) >> SEQ_BITS);
                            for (int column : new int[] {2, 3, 4}) {
                                one.add(known.computeIfAbsent(row.getString(column), key -> known.size()));
                            }
                            for (int column = 5; column <= 8; column++) {
                                one.add(row.getInt(column));
                            }
                            for (int column : new int[] {9, 10}) {
                                one.add(known.computeIfAbsent(row.getString(column), key -> known.size()));
                            }
                            one.add(row.getInt(11));
                            rows.add(one);
                        }
                    }
                }
                for (String one : known.keySet()) {
                    words.add(one);
                }
            }
            out.add("days", days);
            out.addProperty("day", day);
            out.add("people", names);
            out.add("words", words);
            out.add("rows", rows);
            return out;
        }
    }

    private static String dayWhere(long day, long offset) {
        return where(day * DAY_MS - offset, (day + 1) * DAY_MS - offset - 1, "", null);
    }

    static RollbackPlan.Box box(JsonObject ask) {
        if (!ask.has("area") || !ask.get("area").isJsonArray()) {
            return null;
        }
        JsonArray area = ask.getAsJsonArray("area");
        return new RollbackPlan.Box(area.get(0).getAsInt(), area.get(1).getAsInt(), area.get(2).getAsInt(),
                area.get(3).getAsInt(), area.get(4).getAsInt(), area.get(5).getAsInt());
    }

    void bringIn(Path folder, boolean items) {
        if (!Files.isDirectory(folder)) {
            return;
        }
        List<Path> files;
        try (Stream<Path> found = Files.list(folder)) {
            files = found.filter(one -> one.toString().endsWith(".jsonl")).sorted().toList();
        } catch (IOException error) {
            warn.accept("Could not read the old block log.", error);
            return;
        }
        for (Path one : files) {
            try (Stream<String> lines = Files.lines(one, StandardCharsets.UTF_8)) {
                List<BlockRow> blocks = new ArrayList<>();
                List<ItemRow> moved = new ArrayList<>();
                lines.forEach(line -> {
                    try {
                        JsonObject row = JsonParser.parseString(line).getAsJsonObject();
                        Who who = new Who(row.get("p").getAsString(), row.has("u") ? row.get("u").getAsString() : "");
                        long at = row.get("at").getAsLong();
                        int x = row.get("x").getAsInt(), y = row.get("y").getAsInt(), z = row.get("z").getAsInt();
                        String world = row.get("w").getAsString(), action = row.get("a").getAsString();
                        if (items) {
                            moved.add(new ItemRow(at, who, world, x, y, z, "take".equals(action), row.get("n").getAsInt(),
                                    row.get("i").getAsString(), row.get("c").getAsString(), Base64.getDecoder().decode(row.get("s").getAsString())));
                        } else if (ACTIONS.contains(action)) {
                            blocks.add(new BlockRow(at, who, world, x, y, z, action, row.get("from").getAsString(), row.get("to").getAsString(),
                                    row.has("nbt") ? Base64.getDecoder().decode(row.get("nbt").getAsString()) : null));
                        }
                    } catch (RuntimeException broken) {
                        return;
                    }
                });
                write(blocks, moved);
            } catch (IOException | RuntimeException error) {
                warn.accept("Could not move the old block log.", error);
                return;
            }
            try {
                Files.deleteIfExists(one);
            } catch (IOException error) {
                warn.accept("Could not delete the old block log.", error);
            }
        }
        try {
            Files.deleteIfExists(folder);
        } catch (IOException kept) {
            return;
        }
    }
}
