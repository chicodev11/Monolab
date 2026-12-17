package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.LocalDate;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.BiConsumer;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;

final class BlockLog implements Listener {
    private static final int KEEP_DAYS = 30;
    private static final int MOST_PENDING = 200_000;

    private final Path folder;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Queue<String> pending = new ConcurrentLinkedQueue<>();
    private LocalDate sweptOn;

    BlockLog(Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.folder = folder.resolve("blocks");
        this.onTrouble = onTrouble;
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
        if (!pending.isEmpty()) {
            StringBuilder text = new StringBuilder(pending.size() * 160);
            for (String line = pending.poll(); line != null; line = pending.poll()) {
                text.append(line).append('\n');
            }
            try {
                Files.createDirectories(folder);
                Files.writeString(folder.resolve(today + ".jsonl"), text.toString(), StandardCharsets.UTF_8,
                        StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            } catch (IOException error) {
                onTrouble.accept("Couldn't write the block log.", error);
            }
        }
        sweep(today);
    }

    private void sweep(LocalDate today) {
        if (today.equals(sweptOn) || !Files.isDirectory(folder)) {
            return;
        }
        sweptOn = today;
        try (var found = Files.list(folder)) {
            List<Path> all = found.toList();
            for (Path path : all) {
                String name = path.getFileName().toString();
                if (!name.endsWith(".jsonl")) {
                    continue;
                }
                try {
                    if (LocalDate.parse(name.substring(0, name.length() - ".jsonl".length())).isBefore(today.minusDays(KEEP_DAYS))) {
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
