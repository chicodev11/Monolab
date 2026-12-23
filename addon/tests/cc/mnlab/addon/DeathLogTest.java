package cc.mnlab.addon;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.UUID;

final class DeathLogTest {
    private DeathLogTest() {}

    private static void same(Object wanted, Object got) {
        if (!wanted.equals(got)) {
            throw new AssertionError("wanted\n" + wanted + "\ngot\n" + got);
        }
    }

    private static List<?> read(Path file) throws Exception {
        return (List<?>) ((Map<?, ?>) MiniJson.parse(Files.readString(file).replace("\r\n", "\n"))).get("deaths");
    }

    public static void main(String[] args) throws Exception {
        Path folder = Files.createTempDirectory("monolab-deaths");
        Path file = folder.resolve(DeathLog.FILE);
        int[] troubles = {0};
        UUID steve = new UUID(1, 2);
        UUID alex = new UUID(3, 4);

        DeathLog log = new DeathLog(folder, (message, error) -> troubles[0]++);
        log.flush();
        same(false, Files.exists(file));
        log.add("Steve", steve, "minecraft:the_nether", 1.52, 64, -2.25, 1_700_000_000_000L, "Steve tried to swim in lava");
        log.add("Alex", alex, "minecraft:overworld", -10, 70, 20, 1_700_000_100_000L, "Alex was \"slain\" by Zombie");
        log.flush();
        same(Files.readString(Path.of(args[0])).replace("\r\n", "\n").trim(), Files.readString(file).replace("\r\n", "\n").trim());

        DeathLog again = new DeathLog(folder, (message, error) -> troubles[0]++);
        for (int at = 0; at < DeathLog.MOST_EACH + 5; at++) {
            again.add("Steve", steve, "minecraft:overworld", at, 64, 0, "x".repeat(1000));
        }
        again.flush();
        List<?> kept = read(file);
        same(DeathLog.MOST_EACH + 1, kept.size());
        same("Alex", ((Map<?, ?>) kept.get(0)).get("player"));
        same(5.0, ((Map<?, ?>) kept.get(1)).get("x"));
        same(DeathLog.MOST_TEXT, ((String) ((Map<?, ?>) kept.get(1)).get("text")).length());

        for (int at = 0; at < DeathLog.MOST + 50; at++) {
            again.add("P" + at, new UUID(9, at), "minecraft:overworld", 0, 64, 0, null);
        }
        again.flush();
        same(DeathLog.MOST, read(file).size());
        same(0, troubles[0]);

        Files.writeString(file, "{broken");
        DeathLog broken = new DeathLog(folder, (message, error) -> troubles[0]++);
        broken.add("Steve", steve, "minecraft:overworld", 0, 64, 0, "");
        broken.flush();
        same(1, read(file).size());
        same(1, troubles[0]);
        System.out.println("DeathLog: ok");
    }
}
