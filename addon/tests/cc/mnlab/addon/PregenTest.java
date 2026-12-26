package cc.mnlab.addon;

import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

final class PregenTest {
    private PregenTest() {}

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }

    private static final class Fake implements Pregen.Ground {
        final Set<String> made = new HashSet<>();
        final List<Runnable> waiting = new ArrayList<>();
        final Path regions;

        Fake(Path regions) {
            this.regions = regions;
        }

        @Override
        public boolean has(String world) {
            return world.equals("world");
        }

        @Override
        public Path regions(String world) {
            return regions;
        }

        @Override
        public void make(String world, int x, int z, Runnable done) {
            check(made.add(x + " " + z), "made twice");
            waiting.add(done);
        }

        @Override
        public int loaded(String world) {
            return 0;
        }

        @Override
        public int players() {
            return 0;
        }

        @Override
        public double mspt() {
            return 10;
        }

        void land() {
            List<Runnable> now = List.copyOf(waiting);
            waiting.clear();
            now.forEach(Runnable::run);
        }
    }

    public static void main(String[] args) throws IOException {
        Set<String> spiral = new HashSet<>();
        for (int at = 0; at < 49; at++) {
            int[] one = Pregen.region(at);
            check(Math.max(Math.abs(one[0]), Math.abs(one[1])) <= 3, "left the square");
            spiral.add(one[0] + " " + one[1]);
        }
        check(spiral.size() == 49, "missed a region");

        Path folder = Files.createTempDirectory("pregen");
        Path regions = Files.createDirectories(folder.resolve("region"));
        try (DataOutputStream out = new DataOutputStream(Files.newOutputStream(regions.resolve("r.0.0.mca")))) {
            byte[] head = new byte[8192];
            head[2] = 2;
            head[3] = 1;
            head[6] = 3;
            head[7] = 1;
            out.write(head);
            for (String status : new String[] {"minecraft:full", "minecraft:noise"}) {
                var tag = new java.io.ByteArrayOutputStream();
                DataOutputStream line = new DataOutputStream(tag);
                line.writeByte(8);
                line.writeUTF("Status");
                line.writeUTF(status);
                line.writeByte(0);
                byte[] body = tag.toByteArray();
                byte[] sector = new byte[4096];
                sector[3] = (byte) (body.length + 1);
                sector[4] = 3;
                System.arraycopy(body, 0, sector, 5, body.length);
                out.write(sector);
            }
        }
        check(Pregen.full(regions.resolve("r.0.0.mca"), 0, 0), "didn't see a finished chunk");
        check(!Pregen.full(regions.resolve("r.0.0.mca"), 1, 0), "took a half made chunk");

        List<String> said = new ArrayList<>();
        Fake ground = new Fake(regions);
        Pregen pregen = new Pregen(ground, folder, said::add, (what, why) -> {
            throw new AssertionError(what, why);
        });
        check(pregen.obey(new String[] {"start", "moon", "0", "0", "64", "64"}) != null, "took an unknown world");
        check(pregen.obey(new String[] {"start", "world", "0", "0", "600", "600", "square"}) == null, "didn't start");
        for (int step = 0; step < 40; step++) {
            pregen.step();
            ground.land();
        }
        pregen.obey(new String[] {"pause"});
        int half = ground.made.size();
        check(half > 0, "made nothing");
        pregen.step();
        check(ground.made.size() == half, "went on while paused");
        pregen.stop();

        Fake later = new Fake(regions);
        Pregen again = new Pregen(later, folder, said::add, (what, why) -> {
            throw new AssertionError(what, why);
        });
        again.wake();
        check(said.get(said.size() - 1).startsWith("Pregen paused for world."), "forgot the pause");
        again.obey(new String[] {"continue"});
        for (int step = 0; step < 4_000 && again.awake(); step++) {
            again.step();
            later.land();
        }
        Fake broken = new Fake(regions);
        List<String> after = new ArrayList<>();
        Path other = Files.createTempDirectory("pregen");
        Pregen crashed = new Pregen(broken, other, after::add, (what, why) -> {
            throw new AssertionError(what, why);
        });
        crashed.obey(new String[] {"start", "world", "0", "0", "600", "600"});
        crashed.step();
        new Pregen(broken, other, after::add, (what, why) -> {}).wake();
        check(after.get(after.size() - 1).startsWith("Pregen paused for world."), "went on after a crash");
        crashed.stop();
        new Pregen(broken, other, after::add, (what, why) -> {}).wake();
        check(after.get(after.size() - 1).startsWith("Pregen running for world."), "didn't go on after a clean stop");

        Set<String> all = new HashSet<>(ground.made);
        all.addAll(later.made);
        check(!all.contains("0 0") && all.contains("1 0"), "didn't skip only the finished chunk");
        String end = said.get(said.size() - 1);
        check(end.startsWith("Pregen finished for world.") && end.contains("(100.00%)"), end);
        int side = 0;
        for (int x = -60; x < 60; x++) {
            side += new Pregen.Task("world", 0, 0, 600, 600, false).holds(x, 0) ? 1 : 0;
        }
        check(all.size() == side * side - 1, "made " + all.size() + " of " + (side * side - 1));
        check(!Files.exists(folder.resolve("pregen.json")), "kept a finished task");
        System.out.println("PregenTest passed");
    }
}
