package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import io.papermc.paper.event.player.AsyncChatEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.Ageable;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.util.BoundingBox;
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
    private static final int KEEP_CHAT = 32;
    private static final double REACH = 48;
    private static final int MOST_THINGS = 160;

    private final Path flag;
    private final Path out;
    private final Path temp;
    private final BiConsumer<String, Throwable> onTrouble;
    private final ArrayDeque<String> recent = new ArrayDeque<>();
    private final ArrayDeque<String> chats = new ArrayDeque<>();
    private long chatSeq;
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
            synchronized (chats) {
                chats.clear();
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
            Material held = player.getInventory().getItemInMainHand().getType();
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
                    .put("hand", held.isAir() ? null : held.getKey().toString())
                    .end());
        }
        people.append(']');
        StringBuilder things = new StringBuilder("[");
        Set<Integer> seen = new HashSet<>();
        int count = 0;
        for (Player player : players) {
            if (count >= MOST_THINGS) {
                break;
            }
            for (Entity one : player.getNearbyEntities(REACH, REACH / 2, REACH)) {
                if (count >= MOST_THINGS) {
                    break;
                }
                if (one instanceof Player || !seen.add(one.getEntityId())) {
                    continue;
                }
                Location spot = one.getLocation();
                if (spot.getWorld() == null) {
                    continue;
                }
                BoundingBox box = one.getBoundingBox();
                Json json = new Json()
                        .put("i", one.getEntityId())
                        .put("t", one.getType().getKey().toString())
                        .put("w", spot.getWorld().getKey().toString())
                        .put("x", spot.getX())
                        .put("y", spot.getY())
                        .put("z", spot.getZ())
                        .put("yaw", Math.round(spot.getYaw()))
                        .put("wd", Math.max(box.getWidthX(), box.getWidthZ()))
                        .put("ht", box.getHeight())
                        .put("k", one instanceof Enemy ? "h" : one instanceof Ageable ? "p" : one instanceof Item ? "i" : "o");
                if (one instanceof Item item) {
                    json.put("it", item.getItemStack().getType().getKey().toString());
                }
                if (one.customName() != null) {
                    json.put("nm", PlainTextComponentSerializer.plainText().serialize(one.customName()));
                }
                if (count > 0) {
                    things.append(',');
                }
                things.append(json.end());
                count++;
            }
        }
        things.append(']');
        StringBuilder talk = new StringBuilder("[");
        synchronized (chats) {
            boolean first = true;
            for (String one : chats) {
                if (!first) {
                    talk.append(',');
                }
                first = false;
                talk.append(one);
            }
        }
        talk.append(']');
        List<String> storms = new ArrayList<>();
        for (World world : Bukkit.getWorlds()) {
            if (world.hasStorm()) {
                storms.add(world.getKey().toString());
            }
        }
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
                .raw("things", things.toString())
                .raw("chats", talk.toString())
                .put("storms", storms)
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
    public void onChat(AsyncChatEvent event) {
        if (!on) {
            return;
        }
        String text = PlainTextComponentSerializer.plainText().serialize(event.message());
        synchronized (chats) {
            chatSeq++;
            chats.addLast(new Json()
                    .put("s", chatSeq)
                    .put("at", System.currentTimeMillis())
                    .put("p", event.getPlayer().getName())
                    .put("m", text.length() > 200 ? text.substring(0, 200) : text)
                    .end());
            while (chats.size() > KEEP_CHAT) {
                chats.removeFirst();
            }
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
