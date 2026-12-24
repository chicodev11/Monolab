package cc.mnlab.addon;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.BiConsumer;
import org.bukkit.Bukkit;
import org.bukkit.ExplosionResult;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.type.Bed;
import org.bukkit.block.data.type.Stairs;
import org.bukkit.block.data.type.TrapDoor;
import org.bukkit.entity.Enderman;
import org.bukkit.entity.Player;
import org.bukkit.entity.Ravager;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.entity.Wither;
import org.bukkit.entity.Zombie;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.plugin.Plugin;

final class BlockLog implements Listener {
    private static final int KEEP_MOVE_DAYS = 7;
    private static final int MOST_PENDING = 200_000;
    private static final double STEP = 0.25;
    private static final float TURN = 15f;
    private static final long TRACE_MS = 400;
    private static final long SAME_MS = 60;
    private static final BlockFace[] SIDES = {BlockFace.UP, BlockFace.DOWN, BlockFace.NORTH, BlockFace.SOUTH, BlockFace.EAST, BlockFace.WEST};

    private final Path folder;
    private final Path moveFolder;
    private final HistoryStore history;
    private final Plugin plugin;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Queue<HistoryStore.BlockRow> pending = new ConcurrentLinkedQueue<>();
    private final Queue<String> moves = new ConcurrentLinkedQueue<>();
    private final Queue<HistoryStore.ItemRow> items = new ConcurrentLinkedQueue<>();
    private final Map<Spot, Trace> traces = new ConcurrentHashMap<>();
    private final Map<UUID, double[]> lastSpot = new HashMap<>();
    private LocalDate sweptOn;
    private boolean broughtIn;

    BlockLog(Plugin plugin, HistoryStore history, Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.folder = folder;
        this.moveFolder = folder.resolve("moves");
        this.history = history;
        this.plugin = plugin;
        this.onTrouble = onTrouble;
    }

    void sample(Collection<? extends Player> players) {
        if (!AddonConfig.on("block-log") || moves.size() >= MOST_PENDING) {
            lastSpot.clear();
            return;
        }
        long now = System.currentTimeMillis();
        Map<UUID, double[]> seen = new HashMap<>();
        for (Player player : players) {
            Location spot = player.getLocation();
            if (spot.getWorld() == null) {
                continue;
            }
            double[] here = {spot.getX(), spot.getY(), spot.getZ(), spot.getYaw()};
            double[] was = lastSpot.get(player.getUniqueId());
            seen.put(player.getUniqueId(), was);
            if (was != null) {
                double dx = here[0] - was[0], dy = here[1] - was[1], dz = here[2] - was[2];
                double turn = Math.abs(((here[3] - was[3]) % 360 + 540) % 360 - 180);
                if (dx * dx + dy * dy + dz * dz < STEP * STEP && turn < TURN) {
                    continue;
                }
            }
            seen.put(player.getUniqueId(), here);
            moves.add(new Json()
                    .put("at", now)
                    .put("p", player.getName())
                    .put("u", player.getUniqueId().toString())
                    .put("w", spot.getWorld().getKey().toString())
                    .put("x", Math.round(here[0] * 100) / 100.0)
                    .put("y", Math.round(here[1] * 100) / 100.0)
                    .put("z", Math.round(here[2] * 100) / 100.0)
                    .put("yaw", Math.round(here[3]))
                    .end());
        }
        lastSpot.clear();
        lastSpot.putAll(seen);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent event) {
        Block block = event.getBlock();
        Actor who = Actor.of(event.getPlayer());
        gone(who, block, "break");
        Block half = otherHalf(block);
        if (half != null) {
            gone(who, half, "break");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent event) {
        Block block = event.getBlockPlaced();
        Actor who = Actor.of(event.getPlayer());
        if (event instanceof BlockMultiPlaceEvent many) {
            for (BlockState was : many.getReplacedBlockStates()) {
                add(who, was.getBlock(), "place", was.getBlockData().getAsString(), was.getBlock().getBlockData().getAsString(), null);
            }
            return;
        }
        add(who, block, "place", event.getBlockReplacedState().getBlockData().getAsString(), block.getBlockData().getAsString(), null);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onLoose(BlockDestroyEvent event) {
        Block block = event.getBlock();
        Actor who = near(block);
        if (who != null) {
            gone(who, block, "break");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onExplode(EntityExplodeEvent event) {
        if (breaks(event.getExplosionResult())) {
            Actor who = event.getEntity() instanceof TNTPrimed tnt && tnt.getSource() instanceof Player player
                    ? Actor.of(player)
                    : Actor.of(event.getEntityType().getKey().getKey());
            event.blockList().forEach(one -> gone(who, one, "explode"));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBlast(BlockExplodeEvent event) {
        if (breaks(event.getExplosionResult())) {
            Actor who = Actor.of(event.getExplodedBlockState().getType().getKey().getKey());
            event.blockList().forEach(one -> gone(who, one, "explode"));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBurn(BlockBurnEvent event) {
        gone(Actor.of("fire"), event.getBlock(), "burn");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onMob(EntityChangeBlockEvent event) {
        if (event.getEntity() instanceof Enderman || event.getEntity() instanceof Wither
                || event.getEntity() instanceof Ravager || event.getEntity() instanceof Zombie) {
            Block block = event.getBlock();
            add(Actor.of(event.getEntityType().getKey().getKey()), block, "change",
                    block.getBlockData().getAsString(), event.getBlockData().getAsString(), BlockKeep.save(block));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onEmpty(PlayerBucketEmptyEvent event) {
        bucket(event, "place");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onFill(PlayerBucketFillEvent event) {
        bucket(event, "break");
    }

    private void bucket(PlayerBucketEvent event, String action) {
        if (!AddonConfig.on("block-log")) {
            return;
        }
        Block block = event.getBlock();
        Actor who = Actor.of(event.getPlayer());
        String from = block.getBlockData().getAsString();
        Bukkit.getRegionScheduler().run(plugin, block.getLocation(), task -> {
            String to = block.getBlockData().getAsString();
            if (!from.equals(to)) {
                add(who, block, action, from, to, null);
            }
        });
    }

    private static boolean breaks(ExplosionResult result) {
        return result == ExplosionResult.DESTROY || result == ExplosionResult.DESTROY_WITH_DECAY;
    }

    private static Block otherHalf(Block block) {
        BlockData data = block.getBlockData();
        Block other = null;
        if (data instanceof Bed bed) {
            other = block.getRelative(bed.getPart() == Bed.Part.HEAD ? bed.getFacing().getOppositeFace() : bed.getFacing());
        } else if (data instanceof Bisected tall && !(data instanceof Stairs) && !(data instanceof TrapDoor)) {
            other = block.getRelative(tall.getHalf() == Bisected.Half.TOP ? BlockFace.DOWN : BlockFace.UP);
        }
        return other != null && other.getType() == block.getType() ? other : null;
    }

    private Actor near(Block block) {
        long now = System.currentTimeMillis();
        for (BlockFace face : SIDES) {
            Trace trace = traces.get(Spot.of(block.getRelative(face)));
            if (trace != null && now - trace.at() < TRACE_MS) {
                return trace.who();
            }
        }
        return null;
    }

    private void gone(Actor who, Block block, String action) {
        if (block.getType().isAir() || !AddonConfig.on("block-log")) {
            return;
        }
        Trace trace = traces.get(Spot.of(block));
        if (trace != null && trace.gone() && System.currentTimeMillis() - trace.at() < SAME_MS) {
            return;
        }
        add(who, block, action, block.getBlockData().getAsString(), "minecraft:air", BlockKeep.save(block));
    }

    void rolled(Block block, String from, String to) {
        add(Actor.of("rollback"), block, "rollback", from, to, null);
    }

    void edited(Block block, String from, String to, byte[] nbt) {
        add(Actor.of("monolab"), block, to.equals("minecraft:air") ? "break" : "place", from, to, nbt);
    }

    void item(HistoryStore.ItemRow row) {
        if (items.size() < MOST_PENDING) {
            items.add(row);
        }
    }

    private void add(Actor who, Block block, String action, String from, String to, byte[] nbt) {
        if (!AddonConfig.on("block-log") || pending.size() >= MOST_PENDING) {
            return;
        }
        long now = System.currentTimeMillis();
        traces.put(Spot.of(block), new Trace(who, now, to.equals("minecraft:air")));
        pending.add(new HistoryStore.BlockRow(now, who.who(), block.getWorld().getKey().toString(),
                block.getX(), block.getY(), block.getZ(), action, from, to, nbt));
    }

    private record Actor(HistoryStore.Who who) {
        static Actor of(Player player) {
            return new Actor(new HistoryStore.Who(player.getName(), player.getUniqueId().toString()));
        }

        static Actor of(String cause) {
            return new Actor(new HistoryStore.Who("#" + cause, ""));
        }
    }

    private record Spot(java.util.UUID world, int x, int y, int z) {
        static Spot of(Block block) {
            return new Spot(block.getWorld().getUID(), block.getX(), block.getY(), block.getZ());
        }
    }

    private record Trace(Actor who, long at, boolean gone) {}

    synchronized void flush() {
        long old = System.currentTimeMillis() - TRACE_MS;
        traces.values().removeIf(one -> one.at() < old);
        LocalDate today = LocalDate.now();
        if (!broughtIn) {
            broughtIn = true;
            history.bringIn(folder.resolve("blocks"), false);
            history.bringIn(folder.resolve("items"), true);
        }
        history.write(drain(pending), drain(items));
        write(moves, moveFolder, today, "Couldn't write the player moves.");
        if (!today.equals(sweptOn)) {
            sweptOn = today;
            history.sweep();
            sweep(moveFolder, today, KEEP_MOVE_DAYS);
        }
    }

    private static <T> List<T> drain(Queue<T> queue) {
        List<T> out = new ArrayList<>();
        for (T one = queue.poll(); one != null; one = queue.poll()) {
            out.add(one);
        }
        return out;
    }

    private void write(Queue<String> queue, Path into, LocalDate today, String trouble) {
        if (queue.isEmpty()) {
            return;
        }
        StringBuilder text = new StringBuilder(queue.size() * 140);
        for (String line = queue.poll(); line != null; line = queue.poll()) {
            text.append(line).append('\n');
        }
        try {
            Files.createDirectories(into);
            Files.writeString(into.resolve(today + ".jsonl"), text.toString(), StandardCharsets.UTF_8,
                    StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException error) {
            onTrouble.accept(trouble, error);
        }
    }

    private void sweep(Path folder, LocalDate today, int keep) {
        if (!Files.isDirectory(folder)) {
            return;
        }
        try (var found = Files.list(folder)) {
            List<Path> all = found.toList();
            for (Path path : all) {
                String name = path.getFileName().toString();
                if (!name.endsWith(".jsonl")) {
                    continue;
                }
                try {
                    if (LocalDate.parse(name.substring(0, name.length() - ".jsonl".length())).isBefore(today.minusDays(keep))) {
                        Files.deleteIfExists(path);
                    }
                } catch (RuntimeException ignored) {
                }
            }
        } catch (IOException error) {
            onTrouble.accept("Couldn't delete old block logs.", error);
        }
    }
}
