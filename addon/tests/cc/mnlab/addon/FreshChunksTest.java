package cc.mnlab.addon;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.zip.InflaterInputStream;

final class FreshChunksTest {
    private FreshChunksTest() {}

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }

    private record Sample() implements FreshChunks.Shot {
        @Override
        public int lowest() {
            return 0;
        }

        @Override
        public int count() {
            return 2;
        }

        @Override
        public String[] states(int section) {
            if (section == 1) {
                return null;
            }
            String[] out = new String[4096];
            Arrays.fill(out, "minecraft:dirt");
            Arrays.fill(out, 0, 256, "minecraft:stone");
            out[1] = "minecraft:oak_stairs[facing=east,half=bottom]";
            return out;
        }

        @Override
        public String[] biomes(int section) {
            String[] out = new String[64];
            Arrays.fill(out, "minecraft:plains");
            return out;
        }

        @Override
        public byte[] light(int section, boolean sky) {
            byte[] out = new byte[2048];
            out[0] = (byte) (sky ? 0 : 14);
            return out;
        }
    }

    public static void main(String[] args) throws IOException, InterruptedException {
        byte[] raw = new InflaterInputStream(new ByteArrayInputStream(FreshChunks.pack(new Sample()))).readAllBytes();
        Path kept = Path.of(args[0]);
        if (!Files.exists(kept)) {
            Files.writeString(kept, Base64.getEncoder().encodeToString(raw) + "\n");
        }
        check(Files.readString(kept).trim().equals(Base64.getEncoder().encodeToString(raw)), "the chunk format changed");
        check(FreshChunks.Ask.of("minecraft:overworld 1,2 -3,4").spots().equals(List.of(new FreshChunks.Spot(1, 2), new FreshChunks.Spot(-3, 4))), "misread the ask");
        FreshChunks.Ask late = FreshChunks.Ask.of("minecraft:overworld changed 1,2");
        check(late.changed() && late.spots().equals(List.of(new FreshChunks.Spot(1, 2))), "misread the ask for changes");
        check(FreshChunks.Ask.of("minecraft:overworld") == null && FreshChunks.Ask.of("minecraft:overworld 1;2") == null, "took a broken ask");
        List<String> said = new ArrayList<>();
        CountDownLatch done = new CountDownLatch(2);
        new FreshChunks((world, x, z, changed, then) -> then.accept(x == 0 ? new Sample() : null)).hear("minecraft:overworld 0,0 5,0", text -> {
            said.add(text);
            done.countDown();
        });
        check(done.await(5, TimeUnit.SECONDS), "never answered");
        check(said.get(0).contains("\"d\":\"") && !said.get(1).contains("\"d\""), "answered wrong " + said);
        List<String> looked = new ArrayList<>();
        new FreshChunks(new FreshChunks.Source() {
            @Override
            public void take(String world, int x, int z, boolean changed, java.util.function.Consumer<FreshChunks.Shot> then) {
                looked.add("take");
            }

            @Override
            public void sight(String world, FreshChunks.Spot from, FreshChunks.Spot to) {
                looked.add(world + from + to);
            }
        }).hear("minecraft:overworld sight -1,2 3,4", text -> {});
        check(looked.equals(List.of("minecraft:overworld" + new FreshChunks.Spot(-1, 2) + new FreshChunks.Spot(3, 4))), "misread the sight " + looked);
        System.out.println("FreshChunksTest passed");
    }
}
