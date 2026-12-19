package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayDeque;
import java.util.Collection;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerAnimationEvent;
import org.bukkit.event.player.PlayerAnimationType;

final class LiveWatch implements Listener {
    static final long TICKS = 2L;
    private static final long FRESH_MS = 10_000;
    private static final long CHECK_MS = 1_000;
    private static final int KEEP = 256;

    private final Path flag;
    private final Path out;
    private final Path temp;
    private final BiConsumer<String, Throwable> onTrouble;
    private final ArrayDeque<String> recent = new ArrayDeque<>();
    private final Map<UUID, Integer> swings = new ConcurrentHashMap<>();
    private volatile boolean on;
    private long checkedAt;
    private long seq;
    private boolean warned;

    LiveWatch(Path folder, BiConsumer<String, Throwable> onTrouble) {
        this.flag = folder.resolve("watch.on");
        this.out = folder.resolve("watch.json");
        this.temp = folder.resolve("watch.json.tmp");
        this.onTrouble = onTrouble;
    }

    void check() {
        long now = System.currentTimeMillis();
        if (now - checkedAt < CHECK_MS) {
            return;
        }
        checkedAt = now;
        try {
            on = Files.isRegularFile(flag) && now - Files.getLastModifiedTime(flag).toMillis() < FRESH_MS;
        } catch (IOException missing) {
            on = false;
        }
        if (!on) {
            synchronized (recent) {
                recent.clear();
            }
            swings.clear();
        }
    }

    boolean on() {
        return on;
    }

    String snapshot(Collection<? extends Player> players) {
        StringBuilder people = new StringBuilder("[");
        boolean head = true;
        for (Player player : players) {
            Location spot = player.getLocation();
            if (spot.getWorld() == null) {
                continue;
            }
            if (!head) {
                people.append(',');
            }
            head = false;
            people.append(new Json()
                    .put("n", player.getName())
                    .put("u", player.getUniqueId().toString())
                    .put("w", spot.getWorld().getKey().toString())
                    .put("x", Math.round(spot.getX() * 100) / 100.0)
                    .put("y", Math.round(spot.getY() * 100) / 100.0)
                    .put("z", Math.round(spot.getZ() * 100) / 100.0)
                    .put("yaw", Math.round(spot.getYaw()))
                    .put("pitch", Math.round(spot.getPitch()))
                    .put("body", Math.round(player.getBodyYaw()))
                    .put("sw", swings.getOrDefault(player.getUniqueId(), 0))
                    .put("sneak", player.isSneaking())
                    .end());
        }
        people.append(']');
        StringBuilder blocks = new StringBuilder("[");
        long last;
        synchronized (recent) {
            boolean first = true;
            for (String one : recent) {
                if (!first) {
                    blocks.append(',');
                }
                first = false;
                blocks.append(one);
            }
            last = seq;
        }
        blocks.append(']');
        Json times = new Json();
        for (World world : Bukkit.getWorlds()) {
            times.put(world.getKey().toString(), world.getTime());
        }
        return new Json()
                .put("at", System.currentTimeMillis())
                .put("seq", last)
                .raw("players", people.toString())
                .raw("blocks", blocks.toString())
                .raw("times", times.end())
                .end();
    }

    synchronized void write(String text) {
        try {
            Files.createDirectories(out.getParent());
            Files.writeString(temp, text, StandardCharsets.UTF_8);
            try {
                Files.move(temp, out, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException busy) {
                Files.writeString(out, text, StandardCharsets.UTF_8);
            }
        } catch (IOException error) {
            if (!warned) {
                warned = true;
                onTrouble.accept("Couldn't write the live watch file.", error);
            }
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onSwing(PlayerAnimationEvent event) {
        if (on && event.getAnimationType() == PlayerAnimationType.ARM_SWING) {
            swings.merge(event.getPlayer().getUniqueId(), 1, Integer::sum);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent event) {
        add(event.getPlayer(), event.getBlock(), "break", "minecraft:air");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent event) {
        Block block = event.getBlockPlaced();
        add(event.getPlayer(), block, "place", block.getBlockData().getAsString());
    }

    private void add(Player player, Block block, String action, String to) {
        if (!on) {
            return;
        }
        synchronized (recent) {
            seq++;
            recent.addLast(new Json()
                    .put("s", seq)
                    .put("at", System.currentTimeMillis())
                    .put("p", player.getName())
                    .put("w", block.getWorld().getKey().toString())
                    .put("x", block.getX())
                    .put("y", block.getY())
                    .put("z", block.getZ())
                    .put("a", action)
                    .put("to", to)
                    .end());
            while (recent.size() > KEEP) {
                recent.removeFirst();
            }
        }
    }
}
