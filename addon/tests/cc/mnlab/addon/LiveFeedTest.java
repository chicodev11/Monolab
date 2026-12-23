package cc.mnlab.addon;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.UUID;

final class LiveFeedTest {
    private LiveFeedTest() {}

    private static void same(Object wanted, Object got) {
        if (!wanted.equals(got)) {
            throw new AssertionError("wanted\n" + wanted + "\ngot\n" + got);
        }
    }

    private static LiveFeed.Sheet filled(LiveFeed feed, UUID steve, UUID cow) {
        LiveFeed.Sheet sheet = feed.sheet();
        sheet.world("minecraft:overworld", 6000, true);
        sheet.world("minecraft:the_nether", 6000, false);
        sheet.player("Steve", steve, "minecraft:overworld", 1.52, 64, -2.25, 90.4f, -10f, 88f, true, "minecraft:diamond_sword");
        sheet.player("Alex", cow, "minecraft:the_nether", 0, 70, 0, 0f, 0f, 0f, false, null);
        if (sheet.fresh(7)) {
            sheet.thing(7, cow, "minecraft:cow", "minecraft:overworld", 4, 64, 1, 30f, 0.9f, 1.4f, "p", null, "Bess \"B\"");
        }
        if (sheet.fresh(7)) {
            throw new AssertionError("the same entity was new twice");
        }
        sheet.thing(8, steve, "minecraft:item", "minecraft:overworld", 2, 64, 0, 0f, 0.25f, 0.25f, "i", "minecraft:dirt", null);
        return sheet;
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
        same(false, filled(late, steve, cow).end().contains("\"a\":\"break\""));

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
        String text = filled(feed, steve, cow).end().replaceAll("\"at\":\\d+", "\"at\":0");
        same(Files.readString(Path.of(args[0])).replace("\r\n", "\n").trim(), text);

        LiveFeed.Sheet crowd = feed.sheet();
        int added = 0;
        while (!crowd.full()) {
            crowd.thing(added++, cow, "minecraft:cow", "minecraft:overworld", 0, 0, 0, 0f, 1, 1, "p", null, null);
        }
        same(LiveFeed.MOST_THINGS, added);
        feed.write("{}");
        same("{}", Files.readString(folder.resolve("watch.json")).replace("\r\n", "\n"));
        System.out.println("LiveFeed: ok");
    }
}
