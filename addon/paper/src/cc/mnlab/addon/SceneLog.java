package cc.mnlab.addon;

import io.papermc.paper.event.player.AsyncChatEvent;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.LocalDate;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.PlayerDeathEvent;

final class SceneLog implements Listener {
    private static final double REACH = 32;
    private static final int MOST_MOBS = 120;
    private static final int MOST_LINES = 60_000;
    private static final int LONGEST_CHAT = 256;
    private static final long KEEP_MS = 4 * 60_000;
    private static final long AFTER_MS = 75_000;
    private static final long AGAIN_MS = 30_000;
    private static final long CHECK_MS = 5_000;
    private static final long BREAK_GAP_MS = 20_000;
    private static final int BREAKS = 60;
    private static final int KEEP_DAYS = 2;
    private static final long MOST_BYTES = 64L * 1024 * 1024;
    private static final double STEP = 0.3;
    private static final float TURN = 25f;
    private static final Set<String> NATURAL = Set.of(
            "stone", "deepslate", "dirt", "grass_block", "sand", "gravel", "netherrack", "granite", "diorite", "andesite",
            "tuff", "basalt", "blackstone", "end_stone", "short_grass", "tall_grass", "clay", "wheat", "carrots", "potatoes",
            "beetroots", "nether_wart", "sugar_cane", "bamboo", "cactus", "pumpkin", "melon", "terracotta", "soul_sand",
            "soul_soil", "obsidian", "snow", "ice", "mud", "calcite", "kelp", "kelp_plant");

    private record Line(long at, String text) {}

    private record Mark(double x, double y, double z, float yaw, long at, String world) {}

    private record Vital(double health, double most, int food, long at) {}

    private static final class Breaks {
        private int count;
        private long last;
    }

    private final Path flag;
    private final Path folder;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Deque<Line> ring = new ArrayDeque<>();
    private final Map<Integer, Mark> mobs = new HashMap<>();
    private final Map<UUID, Vital> vitals = new HashMap<>();
    private final Map<UUID, Breaks> breaks = new HashMap<>();
    private volatile boolean on;
    private volatile long until;
    private boolean noMobs;
    private long checkedAt;
    private LocalDate sweptOn;

    SceneLog(Path root, BiConsumer<String, Throwable> onTrouble) {
        this.flag = root.resolve("clips.on");
        this.folder = root.resolve("scene");
        this.onTrouble = onTrouble;
    }

    void sample(Collection<? extends Player> players) {
        long now = System.currentTimeMillis();
        if (now - checkedAt >= CHECK_MS) {
            checkedAt = now;
            on = AddonConfig.on("block-log") && Files.isRegularFile(flag);
        }
        if (!on) {
            mobs.clear();
            vitals.clear();
            synchronized (breaks) {
                breaks.clear();
            }
            synchronized (ring) {
                ring.clear();
            }
            return;
        }
        for (Player player : players) {
            vital(player, now);
        }
        vitals.keySet().removeIf(one -> players.stream().noneMatch(player -> player.getUniqueId().equals(one)));
        if (noMobs) {
            return;
        }
        try {
            mobs(players, now);
        } catch (IllegalStateException wrongThread) {
            noMobs = true;
        }
    }

    private void vital(Player player, long now) {
        var top = player.getAttribute(Attribute.MAX_HEALTH);
        double most = top == null ? 20 : top.getValue();
        double health = player.isDead() ? 0 : player.getHealth();
        Vital was = vitals.get(player.getUniqueId());
        if (was != null && was.health() == health && was.most() == most && was.food() == player.getFoodLevel() && now - was.at() < AGAIN_MS) {
            return;
        }
        vitals.put(player.getUniqueId(), new Vital(health, most, player.getFoodLevel(), now));
        add(now, new Json()
                .put("k", "h")
                .put("at", now)
                .put("p", player.getName())
                .put("hp", health)
                .put("max", most)
                .put("food", player.getFoodLevel()));
    }

    private void mobs(Collection<? extends Player> players, long now) {
        Set<Integer> seen = new HashSet<>();
        for (Player player : players) {
            for (Entity one : player.getNearbyEntities(REACH, REACH, REACH)) {
                if (seen.size() >= MOST_MOBS) {
                    break;
                }
                boolean kept = one instanceof LivingEntity && !(one instanceof Player) && !(one instanceof ArmorStand) || one instanceof TNTPrimed;
                if (kept && !one.isDead() && seen.add(one.getEntityId())) {
                    mob(one, now);
                }
            }
        }
        mobs.entrySet().removeIf(one -> {
            if (seen.contains(one.getKey())) {
                return false;
            }
            Mark last = one.getValue();
            add(now, new Json()
                    .put("k", "m")
                    .put("at", now)
                    .put("i", one.getKey())
                    .put("w", last.world())
                    .fine("x", last.x())
                    .fine("y", last.y())
                    .fine("z", last.z())
                    .put("gone", true));
            return true;
        });
    }

    private void mob(Entity one, long now) {
        Location spot = one.getLocation();
        if (spot.getWorld() == null) {
            return;
        }
        Mark was = mobs.get(one.getEntityId());
        if (was != null && now - was.at() < AGAIN_MS) {
            double dx = spot.getX() - was.x(), dy = spot.getY() - was.y(), dz = spot.getZ() - was.z();
            double turn = Math.abs(((spot.getYaw() - was.yaw()) % 360 + 540) % 360 - 180);
            if (dx * dx + dy * dy + dz * dz < STEP * STEP && turn < TURN) {
                return;
            }
        }
        String world = spot.getWorld().getKey().toString();
        mobs.put(one.getEntityId(), new Mark(spot.getX(), spot.getY(), spot.getZ(), spot.getYaw(), now, world));
        add(now, new Json()
                .put("k", "m")
                .put("at", now)
                .put("i", one.getEntityId())
                .put("t", one.getType().getKey().toString())
                .put("w", world)
                .fine("x", spot.getX())
                .fine("y", spot.getY())
                .fine("z", spot.getZ())
                .put("yaw", Math.round(spot.getYaw()))
                .put("ht", one.getHeight())
                .put("nm", one.customName() == null ? null : PlainTextComponentSerializer.plainText().serialize(one.customName())));
    }

    private void add(long now, Json line) {
        synchronized (ring) {
            ring.addLast(new Line(now, line.end()));
            while (ring.size() > MOST_LINES) {
                ring.removeFirst();
            }
        }
    }

    private void hold() {
        if (on) {
            until = System.currentTimeMillis() + AFTER_MS;
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDeath(PlayerDeathEvent event) {
        hold();
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onExplode(EntityExplodeEvent event) {
        if (!event.blockList().isEmpty()) {
            hold();
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBlast(BlockExplodeEvent event) {
        if (!event.blockList().isEmpty()) {
            hold();
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent event) {
        String name = event.getBlock().getType().getKey().getKey();
        if (!on || NATURAL.contains(name) || name.endsWith("_ore") || name.endsWith("_log") || name.endsWith("_leaves")) {
            return;
        }
        long now = System.currentTimeMillis();
        int count;
        synchronized (breaks) {
            Breaks one = breaks.computeIfAbsent(event.getPlayer().getUniqueId(), key -> new Breaks());
            one.count = now - one.last > BREAK_GAP_MS ? 1 : one.count + 1;
            one.last = now;
            count = one.count;
        }
        if (count >= BREAKS) {
            hold();
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChat(AsyncChatEvent event) {
        if (!on) {
            return;
        }
        String text = PlainTextComponentSerializer.plainText().serialize(event.message());
        long now = System.currentTimeMillis();
        add(now, new Json()
                .put("k", "c")
                .put("at", now)
                .put("p", event.getPlayer().getName())
                .put("m", text.length() > LONGEST_CHAT ? text.substring(0, LONGEST_CHAT) : text));
    }

    synchronized void flush() {
        LocalDate today = LocalDate.now();
        if (!today.equals(sweptOn)) {
            sweptOn = today;
            sweep(today);
        }
        long now = System.currentTimeMillis();
        List<Line> out = new ArrayList<>();
        synchronized (ring) {
            if (now <= until) {
                out.addAll(ring);
                ring.clear();
            } else {
                while (!ring.isEmpty() && ring.peekFirst().at() < now - KEEP_MS) {
                    ring.removeFirst();
                }
            }
        }
        if (out.isEmpty()) {
            return;
        }
        StringBuilder text = new StringBuilder(out.size() * 150);
        out.forEach(one -> text.append(one.text()).append('\n'));
        try {
            Files.createDirectories(folder);
            Path file = folder.resolve(today + ".jsonl");
            if (Files.exists(file) && Files.size(file) > MOST_BYTES) {
                return;
            }
            Files.writeString(file, text.toString(), StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException error) {
            onTrouble.accept("Couldn't write the recording details.", error);
        }
    }

    private void sweep(LocalDate today) {
        if (!Files.isDirectory(folder)) {
            return;
        }
        try (var found = Files.list(folder)) {
            for (Path path : found.toList()) {
                String name = path.getFileName().toString();
                if (name.endsWith(".jsonl") && name.substring(0, name.length() - ".jsonl".length()).compareTo(today.minusDays(KEEP_DAYS).toString()) < 0) {
                    Files.deleteIfExists(path);
                }
            }
        } catch (IOException error) {
            onTrouble.accept("Couldn't delete old recording details.", error);
        }
    }
}
