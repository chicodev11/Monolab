package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.LocalDate;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.BiConsumer;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;

final class BlockLog implements Listener {
    private static final int KEEP_DAYS = 30;
    private static final int KEEP_MOVE_DAYS = 7;
    private static final int MOST_PENDING = 200_000;
    private static final double STEP = 0.25;
    private static final float TURN = 15f;

    private final Path folder;
    private final Path moveFolder;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Queue<String> pending = new ConcurrentLinkedQueue<>();
    private final Queue<String> moves = new ConcurrentLinkedQueue<>();
    private final Map<UUID, double[]> lastSpot = new HashMap<>();
    private LocalDate sweptOn;

    BlockLog(Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.folder = folder.resolve("blocks");
        this.moveFolder = folder.resolve("moves");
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
        add(event.getPlayer(), block, "break", block.getBlockData().getAsString(), "minecraft:air");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent event) {
        Block block = event.getBlockPlaced();
        add(event.getPlayer(), block, "place", event.getBlockReplacedState().getBlockData().getAsString(), block.getBlockData().getAsString());
    }

    private void add(Player player, Block block, String action, String from, String to) {
        if (!AddonConfig.on("block-log") || pending.size() >= MOST_PENDING) {
            return;
        }
        pending.add(new Json()
                .put("at", System.currentTimeMillis())
                .put("p", player.getName())
                .put("u", player.getUniqueId().toString())
                .put("w", block.getWorld().getKey().toString())
                .put("x", block.getX())
                .put("y", block.getY())
                .put("z", block.getZ())
                .put("a", action)
                .put("from", from)
                .put("to", to)
                .end());
    }

    void flush() {
        LocalDate today = LocalDate.now();
        write(pending, folder, today, "Couldn't write the block log.");
        write(moves, moveFolder, today, "Couldn't write the player moves.");
        if (!today.equals(sweptOn)) {
            sweptOn = today;
            sweep(folder, today, KEEP_DAYS);
            sweep(moveFolder, today, KEEP_MOVE_DAYS);
        }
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
