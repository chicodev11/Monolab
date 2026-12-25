package cc.mnlab.addon;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

final class WatchLine {
    static final int AHEAD = 6;
    static final String EYES = "eyes ";
    static final String DRIVE = "drive ";
    static final String GROUND = "ground ";
    static final long BEAT_MS = 1_000;
    private static final long TIMES_MS = 1_000;
    private static final long TIMES_JUMP = 100;
    private static final int QUIET_MS = 20_000;
    private static final int MOST_CLIENTS = 8;
    private static final int MOST_LINE = 4 * 1024;

    record Note(long seq, String json) {}

    record Thing(String still, String move, String json) {}

    record Frame(
            long at,
            long seq,
            Map<String, String> players,
            Map<Integer, Thing> things,
            Map<String, Long> times,
            List<String> storms,
            List<Note> blocks,
            List<Note> chats,
            Map<String, String> views,
            List<Note> sounds) {
        String text() {
            return body(new Json());
        }

        private String body(Json out) {
            Json clock = new Json();
            times.forEach((world, time) -> clock.put(world, time.longValue()));
            out.put("at", at)
                    .put("seq", seq)
                    .raw("players", list(players.values()))
                    .raw("blocks", list(blocks.stream().map(Note::json).toList()))
                    .raw("times", clock.end())
                    .raw("things", list(things.values().stream().map(Thing::json).toList()))
                    .raw("chats", list(chats.stream().map(Note::json).toList()))
                    .put("storms", storms);
            if (!views.isEmpty()) {
                out.raw("views", list(views.values()));
            }
            if (!sounds.isEmpty()) {
                out.raw("sounds", list(sounds.stream().map(Note::json).toList()));
            }
            return out.end();
        }
    }

    static final class Mirror {
        private Frame was;
        private Map<String, Long> times = Map.of();
        private long timesAt;

        String next(Frame now) {
            Frame before = was;
            was = now;
            if (before == null) {
                told(now);
                return now.body(new Json().put("type", "full"));
            }
            Json out = new Json().put("type", "diff").put("at", now.at());
            boolean news = false;

            List<String> players = new ArrayList<>();
            now.players().forEach((uuid, json) -> {
                if (!json.equals(before.players().get(uuid))) {
                    players.add(json);
                }
            });
            List<String> gone = before.players().keySet().stream().filter(uuid -> !now.players().containsKey(uuid)).toList();
            List<String> things = new ArrayList<>();
            List<String> moves = new ArrayList<>();
            now.things().forEach((id, thing) -> {
                Thing old = before.things().get(id);
                if (old == null || !old.still().equals(thing.still())) {
                    things.add(thing.json());
                } else if (!old.move().equals(thing.move())) {
                    moves.add("[" + id + "," + thing.move() + "]");
                }
            });
            List<String> lost = before.things().keySet().stream().filter(id -> !now.things().containsKey(id)).map(String::valueOf).toList();
            news |= add(out, "players", players) | add(out, "things", things) | add(out, "moves", moves) | add(out, "lost", lost);
            news |= add(out, "blocks", newer(now.blocks(), before.blocks())) | add(out, "chats", newer(now.chats(), before.chats()));
            news |= add(out, "sounds", newer(now.sounds(), before.sounds()));
            if (!now.views().equals(before.views())) {
                out.raw("views", list(now.views().values()));
                news = true;
            }
            if (!gone.isEmpty()) {
                out.put("gone", gone);
                news = true;
            }
            if (!now.storms().equals(before.storms())) {
                out.raw("storms", now.storms().isEmpty() ? "[]" : quoted(now.storms()));
                news = true;
            }
            if (clockMoved(now)) {
                Json clock = new Json();
                now.times().forEach((world, time) -> clock.put(world, time.longValue()));
                out.raw("times", clock.end());
                told(now);
                news = true;
            }
            return news ? out.end() : null;
        }

        private void told(Frame now) {
            times = now.times();
            timesAt = now.at();
        }

        private boolean clockMoved(Frame now) {
            if (now.times().equals(times)) {
                return false;
            }
            if (now.at() - timesAt >= TIMES_MS || !now.times().keySet().equals(times.keySet())) {
                return true;
            }
            return now.times().entrySet().stream().anyMatch(one -> Math.abs(one.getValue() - times.get(one.getKey())) > TIMES_JUMP);
        }

        private static List<String> newer(List<Note> now, List<Note> before) {
            long last = before.isEmpty() ? 0 : before.get(before.size() - 1).seq();
            return now.stream().filter(one -> one.seq() > last).map(Note::json).toList();
        }

        private static boolean add(Json out, String name, List<String> list) {
            if (list.isEmpty()) {
                return false;
            }
            out.raw(name, list(list));
            return true;
        }

        private static String quoted(List<String> values) {
            String whole = new Json().put("v", values).end();
            return whole.substring(whole.indexOf('['), whole.length() - 1);
        }
    }

    private final class Client {
        private final Socket socket;
        private final Mirror mirror = new Mirror();
        private Frame seen;
        private volatile UUID eyes;
        private int ahead;
        private boolean closed;

        Client(Socket socket) {
            this.socket = socket;
        }

        void write() {
            long last = System.nanoTime();
            try {
                while (true) {
                    Frame next = null;
                    long age;
                    synchronized (lock) {
                        while (!closed) {
                            if (newest != seen && ahead < AHEAD) {
                                next = newest;
                                seen = newest;
                                break;
                            }
                            long left = BEAT_MS - (System.nanoTime() - last) / 1_000_000;
                            if (left <= 0) {
                                break;
                            }
                            lock.wait(left);
                        }
                        if (closed) {
                            return;
                        }
                        age = newest == null ? -1 : System.currentTimeMillis() - newest.at();
                    }
                    String text = next == null ? new Json().put("type", "beat").put("age", age).end() : mirror.next(next);
                    if (text == null) {
                        continue;
                    }
                    if (next != null) {
                        synchronized (lock) {
                            ahead++;
                        }
                    }
                    say(socket, text);
                    last = System.nanoTime();
                }
            } catch (IOException gone) {
                shut(socket);
            } catch (InterruptedException stopped) {
                Thread.currentThread().interrupt();
            }
        }

        void heard() {
            synchronized (lock) {
                ahead = Math.max(0, ahead - 1);
                lock.notifyAll();
            }
        }

        void close() {
            synchronized (lock) {
                closed = true;
                lock.notifyAll();
            }
            shut(socket);
        }
    }

    private final Object lock = new Object();
    private final Path file;
    private final BiConsumer<String, Throwable> onTrouble;
    private final List<Client> clients = new CopyOnWriteArrayList<>();
    private volatile Consumer<String> driver = text -> {};
    private volatile BiConsumer<String, Consumer<String>> ground;
    private Frame newest;
    private ServerSocket server;
    private String token;

    WatchLine(Path file, BiConsumer<String, Throwable> onTrouble) {
        this.file = file;
        this.onTrouble = onTrouble;
    }

    void driver(Consumer<String> hears) {
        driver = hears;
    }

    void ground(BiConsumer<String, Consumer<String>> hears) {
        ground = hears;
    }

    void start() {
        try {
            server = new ServerSocket(0, MOST_CLIENTS, InetAddress.getByAddress(new byte[] {127, 0, 0, 1}));
            byte[] bytes = new byte[24];
            new SecureRandom().nextBytes(bytes);
            token = HexFormat.of().formatHex(bytes);
            Files.createDirectories(file.getParent());
            Files.deleteIfExists(file);
            try {
                Files.createFile(file, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            } catch (UnsupportedOperationException windows) {
                Files.createFile(file);
            }
            Files.writeString(file, new Json().put("port", (long) server.getLocalPort()).put("token", token).end(), StandardCharsets.UTF_8);
        } catch (IOException error) {
            onTrouble.accept("The live watch connection could not start; the app reads the watch file instead.", error);
            stop();
            return;
        }
        ServerSocket open = server;
        run("Monolab-watch-line", () -> accept(open));
    }

    static UUID who(String text) {
        try {
            return UUID.fromString(text.trim());
        } catch (IllegalArgumentException nobody) {
            return null;
        }
    }

    void eyes(Set<UUID> into) {
        for (Client client : clients) {
            UUID one = client.eyes;
            if (one != null) {
                into.add(one);
            }
        }
    }

    boolean busy() {
        return !clients.isEmpty();
    }

    void offer(Frame frame) {
        synchronized (lock) {
            newest = frame;
            lock.notifyAll();
        }
    }

    void stop() {
        ServerSocket open = server;
        server = null;
        if (open == null) {
            return;
        }
        try {
            open.close();
        } catch (IOException ignored) {
        }
        clients.forEach(Client::close);
        try {
            Files.deleteIfExists(file);
        } catch (IOException ignored) {
        }
    }

    private void accept(ServerSocket open) {
        while (!open.isClosed()) {
            Socket socket;
            try {
                socket = open.accept();
            } catch (IOException closed) {
                return;
            }
            if (clients.size() >= MOST_CLIENTS) {
                shut(socket);
                continue;
            }
            run("Monolab-watch-reader", () -> serve(open, socket));
        }
    }

    private void serve(ServerSocket open, Socket socket) {
        Client client = new Client(socket);
        try (socket;
                BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8), MOST_LINE)) {
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(QUIET_MS / 2);
            if (!welcome(line(in))) {
                say(socket, new Json().put("type", "error").put("message", "Wrong token.").end());
                return;
            }
            socket.setSoTimeout(QUIET_MS);
            Json welcome = new Json().put("type", "welcome");
            BiConsumer<String, Consumer<String>> chunks = ground;
            say(socket, chunks == null ? welcome.end() : welcome.put("ground", true).end());
            synchronized (lock) {
                client.seen = newest;
            }
            clients.add(client);
            if (open.isClosed()) {
                return;
            }
            run("Monolab-watch-writer", client::write);
            String text;
            while ((text = line(in)) != null) {
                if (text.isEmpty()) {
                    client.heard();
                } else if (text.startsWith(EYES)) {
                    client.eyes = who(text.substring(EYES.length()));
                } else if (text.startsWith(DRIVE)) {
                    driver.accept(text.substring(DRIVE.length()));
                } else if (chunks != null && text.startsWith(GROUND)) {
                    chunks.accept(text.substring(GROUND.length()), reply -> {
                        try {
                            say(socket, reply);
                        } catch (IOException gone) {
                            shut(socket);
                        }
                    });
                }
            }
        } catch (IOException gone) {
        } finally {
            clients.remove(client);
            client.close();
        }
    }

    private boolean welcome(String text) {
        if (text == null) {
            return false;
        }
        try {
            return MiniJson.parse(text) instanceof Map<?, ?> hello
                    && "hello".equals(hello.get("type"))
                    && hello.get("token") instanceof String given
                    && MessageDigest.isEqual(given.getBytes(StandardCharsets.UTF_8), token.getBytes(StandardCharsets.UTF_8));
        } catch (RuntimeException broken) {
            return false;
        }
    }

    private static String line(BufferedReader in) throws IOException {
        StringBuilder text = new StringBuilder();
        int letter;
        while ((letter = in.read()) != -1) {
            if (letter == '\n') {
                return text.toString();
            }
            if (text.length() >= MOST_LINE) {
                return null;
            }
            text.append((char) letter);
        }
        return null;
    }

    private static void say(Socket socket, String text) throws IOException {
        byte[] bytes = (text + "\n").getBytes(StandardCharsets.UTF_8);
        synchronized (socket) {
            socket.getOutputStream().write(bytes);
        }
    }

    private static void shut(Socket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
        }
    }

    private static void run(String name, Runnable work) {
        Thread thread = new Thread(work, name);
        thread.setDaemon(true);
        thread.start();
    }

    private static String list(Iterable<String> all) {
        return "[" + String.join(",", all) + "]";
    }
}
