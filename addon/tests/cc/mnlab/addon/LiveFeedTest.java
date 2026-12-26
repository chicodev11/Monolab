package cc.mnlab.addon;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

final class LiveFeedTest {
    private LiveFeedTest() {}

    private static void same(Object wanted, Object got) {
        if (!Objects.equals(wanted, got)) {
            throw new AssertionError("wanted\n" + wanted + "\ngot\n" + got);
        }
    }

    private static LiveFeed.Sheet filled(LiveFeed feed, UUID steve, UUID cow) {
        LiveFeed.Sheet sheet = feed.sheet();
        sheet.world("minecraft:overworld", 6000, true);
        sheet.world("minecraft:the_nether", 6000, false);
        sheet.player("Steve", steve, "minecraft:overworld", 1.52, 64, -2.25, 90.4f, -10f, 88f, true, null, null, "minecraft:diamond_sword", null, false);
        sheet.player("Alex", cow, "minecraft:the_nether", 0, 70, 0, 0f, 0f, 0f, false, null, null, null, null, false);
        if (sheet.fresh(7)) {
            sheet.thing(7, cow, "minecraft:cow", "minecraft:overworld", 4, 64, 1, 30f, 0.9f, 1.4f, "p", null, "Bess \"B\"", null, null, null, null, false);
        }
        if (sheet.fresh(7)) {
            throw new AssertionError("the same entity was new twice");
        }
        sheet.thing(8, steve, "minecraft:item", "minecraft:overworld", 2, 64, 0, 0f, 0.25f, 0.25f, "i", "minecraft:dirt", null, null, null, null, null, false);
        return sheet;
    }

    private static Socket call(Path file, String token) throws Exception {
        Map<?, ?> live = (Map<?, ?>) MiniJson.parse(Files.readString(file));
        Socket socket = new Socket(InetAddress.getLoopbackAddress(), ((Number) live.get("port")).intValue());
        socket.setSoTimeout(5_000);
        say(socket, new Json().put("type", "hello").put("token", token == null ? (String) live.get("token") : token).end());
        return socket;
    }

    private static void say(Socket socket, String text) throws Exception {
        socket.getOutputStream().write((text + "\n").getBytes(StandardCharsets.UTF_8));
    }

    private static BufferedReader read(Socket socket) throws Exception {
        return new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
    }

    private static String news(BufferedReader in) throws Exception {
        String text = in.readLine();
        while (text != null && text.contains("\"beat\"")) {
            text = in.readLine();
        }
        return text;
    }

    private static WatchLine.Frame at(LiveFeed feed, UUID who, double x) {
        LiveFeed.Sheet sheet = feed.sheet();
        sheet.player("Steve", who, "minecraft:overworld", x, 64, 0, 0f, 0f, 0f, false, null, null, null, null, false);
        return sheet.end();
    }

    private static void wait(LiveFeed feed, boolean on) throws Exception {
        for (int tries = 0; tries < 100 && feed.on() != on; tries++) {
            Thread.sleep(20);
            feed.check();
        }
        same(on, feed.on());
    }

    private static void line(UUID steve, UUID cow) throws Exception {
        Path folder = Files.createTempDirectory("monolab-line");
        Path file = folder.resolve("watch-live.json");
        LiveFeed feed = new LiveFeed(folder, (message, error) -> {
            throw new AssertionError(message, error);
        });
        feed.listen();
        try (Socket wrong = call(file, "nope")) {
            same(true, read(wrong).readLine().contains("Wrong token."));
        }
        feed.check();
        same(false, feed.on());
        try (Socket socket = call(file, null)) {
            BufferedReader in = read(socket);
            same("{\"type\":\"welcome\"}", in.readLine());
            wait(feed, true);
            feed.publish(at(feed, steve, 0));
            same(true, news(in).startsWith("{\"type\":\"full\""));
            for (int step = 1; step <= 40; step++) {
                feed.publish(at(feed, steve, step));
                Thread.sleep(3);
            }
            int lines = 0;
            String last = "";
            while (!last.contains("\"x\":40.0")) {
                last = news(in);
                lines++;
                say(socket, "");
            }
            if (lines > WatchLine.AHEAD + 1) {
                throw new AssertionError("a slow reader got " + lines + " old states");
            }
            same(false, Files.exists(folder.resolve("watch.json")));
        }
        wait(feed, false);
        feed.stop();
        same(false, Files.exists(file));
    }

    public static void main(String[] args) throws Exception {
        Path folder = Files.createTempDirectory("monolab-feed");
        Path flag = folder.resolve("watch.on");
        UUID steve = new UUID(1, 2);
        UUID cow = new UUID(3, 4);

        LiveFeed idle = new LiveFeed(folder, (message, error) -> {});
        idle.check();
        same(false, idle.on());
        Files.writeString(flag, "1");
        Files.setLastModifiedTime(flag, FileTime.fromMillis(System.currentTimeMillis() - 11_000));
        LiveFeed late = new LiveFeed(folder, (message, error) -> {});
        late.check();
        same(false, late.on());
        late.block("Steve", "minecraft:overworld", 1, 2, 3, false, null);
        same(false, filled(late, steve, cow).end().text().contains("\"a\":\"break\""));

        Files.setLastModifiedTime(flag, FileTime.fromMillis(System.currentTimeMillis()));
        LiveFeed feed = new LiveFeed(folder, (message, error) -> {});
        feed.check();
        same(true, feed.on());
        for (int time : new int[] {-1, 0, 2, 4, 0, 2, -1, 1}) {
            feed.swingAt(steve, time);
        }
        feed.chat("Steve", "hi");
        feed.block("Steve", "minecraft:overworld", 3, 64, -4, true, "Block{minecraft:oak_stairs}[facing=east,half=bottom]");
        feed.block("Steve", "minecraft:overworld", 3, 65, -4, false, null);
        String text = filled(feed, steve, cow).end().text().replaceAll("\"at\":\\d+", "\"at\":0");
        same(Files.readString(Path.of(args[0])).replace("\r\n", "\n").trim(), text);

        WatchLine.Mirror mirror = new WatchLine.Mirror();
        StringBuilder told = new StringBuilder(mirror.next(filled(feed, steve, cow).end())).append('\n');
        same(null, mirror.next(filled(feed, steve, cow).end()));
        feed.chat("Alex", "bye");
        feed.block("Alex", "minecraft:overworld", 5, 64, 5, false, null);
        LiveFeed.Sheet next = feed.sheet();
        next.world("minecraft:overworld", 9000, false);
        next.world("minecraft:the_nether", 9000, false);
        next.player("Steve", steve, "minecraft:overworld", 2.5, 64, -2.25, 90.4f, -10f, 88f, false, null, null, null, null, false);
        next.thing(7, cow, "minecraft:cow", "minecraft:overworld", 5, 64, 1, 45f, 0.9f, 1.4f, "p", null, "Bess \"B\"", null, null, null, null, false);
        next.thing(9, cow, "minecraft:pig", "minecraft:overworld", 1, 64, 1, 0f, 0.9f, 0.9f, "p", null, null, null, null, null, null, false);
        told.append(mirror.next(next.end()));
        same(Files.readString(Path.of(args[1])).replace("\r\n", "\n").trim(), told.toString().replaceAll("\"at\":\\d+", "\"at\":0"));
        LiveFeed binary = new LiveFeed(folder, (message, error) -> {});
        binary.check();
        WatchLine.Mirror packed = new WatchLine.Mirror(true);
        packed.next(at(binary, steve, 0));
        binary.block("Alex", "minecraft:overworld", 5, -64, -5, false, null);
        binary.block("", "minecraft:overworld", 6, 64, 5, true, "minecraft:stone");
        String rest = packed.next(at(binary, steve, 0)).replaceAll("\"at\":\\d+", "\"at\":0");
        same(false, rest.contains("blocks"));
        List<WatchLine.Note> notes = packed.blocks().stream()
                .map(one -> new WatchLine.Note(one.seq(), one.json(), new WatchLine.Change(1_000 + one.seq(), one.change().player(), one.change().world(), one.change().x(), one.change().y(), one.change().z(), one.change().to())))
                .toList();
        same(Files.readString(Path.of(args[2])).trim(), HexFormat.of().formatHex(WatchLine.framed(WatchLine.DIFF_FRAME, out -> WatchLine.changes(out, rest, notes))));
        line(steve, cow);

        Files.writeString(flag, steve.toString());
        LiveFeed eyed = new LiveFeed(folder, (message, error) -> {});
        eyed.check();
        same(java.util.Set.of(steve), eyed.eyes());
        WatchLine.Mirror watcher = new WatchLine.Mirror();
        watcher.next(filled(eyed, steve, cow).end());
        eyed.sound(cow, "minecraft:block.stone.step", 0.15, 1, null, 7);
        eyed.sound(steve, "minecraft:block.stone.step", 0.15, 1, new double[] {1, 2, 3}, null);
        LiveFeed.Sheet seen = filled(eyed, steve, cow);
        seen.view(steve, "{\"uuid\":\"a\"}");
        String heard = watcher.next(seen.end()).replaceAll("\"at\":\\d+", "\"at\":0");
        same("{\"type\":\"diff\",\"at\":0,\"sounds\":[{\"seq\":1,\"uuid\":\"" + steve
                + "\",\"id\":\"minecraft:block.stone.step\",\"volume\":15,\"pitch\":100,\"x\":1.0,\"y\":2.0,\"z\":3.0}],\"views\":[{\"uuid\":\"a\"}]}", heard);
        same(true, watcher.next(filled(eyed, steve, cow).end()).endsWith("\"views\":[]}"));

        LiveFeed natural = new LiveFeed(folder, (message, error) -> {});
        natural.check();
        natural.block("Steve", "minecraft:overworld", 1, 2, 3, true, "minecraft:stone");
        natural.changed("minecraft:overworld", 1, 2, 3, "Block{minecraft:stone}");
        natural.changed("minecraft:overworld", 1, 2, 3, "Block{minecraft:cave_air}");
        natural.changed("minecraft:overworld", 1, 2, 3, "Block{minecraft:air}");
        natural.changed("minecraft:overworld", 1, 2, 4, "Block{minecraft:wheat}[age=3]");
        String grown = natural.sheet().end().text();
        same(true, grown.contains("\"seq\":3,"));
        same(true, grown.contains("\"p\":\"\",\"w\":\"minecraft:overworld\",\"x\":1,\"y\":2,\"z\":3,\"a\":\"break\",\"to\":\"minecraft:air\""));
        same(true, grown.contains("\"a\":\"place\",\"to\":\"minecraft:wheat[age=3]\""));

        LiveFeed flood = new LiveFeed(folder, (message, error) -> {});
        flood.check();
        for (int at = 0; at < 2050; at++) {
            flood.seen("minecraft:overworld", at, 2, 3, "minecraft:stone");
        }
        flood.seen("minecraft:overworld", 0, 2, 3, "minecraft:dirt");
        String filled = flood.sheet().end().text();
        same(true, filled.contains("\"seq\":2050,"));
        same(true, filled.contains("\"s\":3,") && !filled.contains("\"s\":2,"));
        same(true, filled.contains("\"to\":\"minecraft:dirt\""));

        LiveFeed paced = new LiveFeed(folder, (message, error) -> {});
        filled(paced, steve, cow).end();
        String fresh = filled(paced, steve, cow).end().text();
        LiveFeed.Sheet resting = paced.sheet();
        same(true, resting.full());
        resting.thing(99, cow, "minecraft:cow", "minecraft:overworld", 0, 0, 0, 0f, 1, 1, "p", null, null, null, null, null, null, false);
        String kept = resting.end().text();
        same(true, fresh.contains("minecraft:cow") && kept.contains("minecraft:cow"));
        same(false, kept.contains("\"i\":99"));
        same(false, paced.sheet().full());

        LiveFeed fallen = new LiveFeed(folder, (message, error) -> {});
        WatchLine.Mirror mourner = new WatchLine.Mirror();
        mourner.next(filled(fallen, steve, cow).end());
        LiveFeed.Sheet dying = fallen.sheet();
        if (dying.full()) {
            dying.end();
            dying = fallen.sheet();
        }
        dying.player("Steve", steve, "minecraft:overworld", 1.52, 64, -2.25, 90.4f, -10f, 88f, true, null, null, null, null, true);
        dying.thing(7, cow, "minecraft:cow", "minecraft:overworld", 4, 64, 1, 30f, 0.9f, 1.4f, "p", null, "Bess", null, null, null, null, true);
        String falls = mourner.next(dying.end());
        same(true, falls.contains("\"sneak\":true,\"dead\":true}"));
        same(true, falls.contains("\"nm\":\"Bess\",\"dead\":true}"));

        same("glide", LiveFeed.pose("FALL_FLYING", false, false));
        same("swim", LiveFeed.pose("SWIMMING", true, false));
        same("crawl", LiveFeed.pose("SWIMMING", false, false));
        same("ride", LiveFeed.pose("STANDING", false, true));
        same(null, LiveFeed.pose("CROUCHING", false, false));
        LiveFeed armed = new LiveFeed(folder, (message, error) -> {});
        LiveFeed.Sheet dressed = armed.sheet();
        if (dressed.full()) {
            dressed.end();
            dressed = armed.sheet();
        }
        dressed.player("Steve", steve, "minecraft:overworld", 0, 64, 0, 0f, 0f, 0f, false, "sleep", 180, null, "helmet", false);
        dressed.thing(7, cow, "minecraft:zombie", "minecraft:overworld", 4, 64, 1, 30f, 0.6f, 1.9f, "h", null, null, null, null, "minecraft:bow", "boots", false);
        String clothes = dressed.end().text();
        same(true, clothes.contains("\"wr\":\"helmet\""));
        same(true, clothes.contains("\"ps\":\"sleep\",\"bd\":180"));
        same(true, clothes.contains("\"hd\":\"minecraft:bow\",\"wr\":\"boots\""));

        LiveFeed.Sheet crowd = feed.sheet();
        if (crowd.full()) {
            crowd = feed.sheet();
        }
        int added = 0;
        while (!crowd.full()) {
            crowd.thing(added++, cow, "minecraft:cow", "minecraft:overworld", 0, 0, 0, 0f, 1, 1, "p", null, null, null, null, null, null, false);
        }
        same(LiveFeed.MOST_THINGS, added);
        feed.write("{}");
        same("{}", Files.readString(folder.resolve("watch.json")).replace("\r\n", "\n"));
        System.out.println("LiveFeed: ok");
    }
}
