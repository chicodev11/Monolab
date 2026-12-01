package com.github.chicodev11.monolab.addon;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Display;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.bukkit.scoreboard.Scoreboard;
import org.bukkit.scoreboard.Team;
import org.bukkit.util.Transformation;
import org.joml.AxisAngle4f;
import org.joml.Vector3f;

/**
 * Studio nametags: text over a player's head, from the {@code nametag} file with the highest {@code priority} whose
 * {@code show} fits that player. It is a text display riding the player (never saved into the world), filled with
 * that player's placeholders, so everyone sees the same tag on them. {@code hideVanilla} puts the player in a team
 * that hides the normal name on each viewer's scoreboard, unless a team of something else already holds them.
 */
final class StudioNametags implements Listener {
    static final long TICK_EVERY = 10L;
    private static final String TEAM = "monolab_nametag";

    private final Plugin plugin;
    private final BiConsumer<String, Throwable> warn;
    private final NamespacedKey key;
    private volatile List<Studio.Resource> nametags = List.of();
    private final Map<UUID, TextDisplay> shown = new ConcurrentHashMap<>();
    /** Names whose normal name this hides. */
    private final Set<String> hidden = ConcurrentHashMap.newKeySet();
    private long ticks;

    StudioNametags(Plugin plugin, BiConsumer<String, Throwable> warn) {
        this.plugin = plugin;
        this.warn = warn;
        this.key = new NamespacedKey(plugin, "nametag");
    }

    void register(Studio studio) {
        studio.add(new Studio.Feature() {
            @Override
            public String kind() {
                return "nametag";
            }

            @Override
            public void apply(List<Studio.Resource> resources) {
                nametags = List.copyOf(resources);
                // Rebuilt from scratch: the next tick puts up what is there now.
                for (UUID id : List.copyOf(shown.keySet())) {
                    take(id);
                }
                ticks = 0;
            }
        });
    }

    /** Every half second on the global region thread. */
    void tick() {
        long now = ticks++;
        Set<String> hide = new HashSet<>();
        for (Player player : Bukkit.getOnlinePlayers()) {
            Studio.Resource one = nametags.isEmpty() ? null : StudioText.pick(nametags, player);
            if (one == null) {
                if (shown.containsKey(player.getUniqueId())) {
                    take(player.getUniqueId());
                }
                continue;
            }
            Map<String, Object> data = one.data();
            if (!Boolean.FALSE.equals(data.get("hideVanilla"))) {
                hide.add(player.getName());
            }
            int every = Math.max(1, StudioText.number(data, "refreshTicks", 20, 10, 1200) / (int) TICK_EVERY);
            boolean refresh = now % every == 0;
            player.getScheduler().run(plugin, task -> {
                try {
                    show(player, one.id(), data, refresh);
                } catch (RuntimeException error) {
                    warn.accept("A studio nametag failed: " + one.id(), error);
                }
            }, null);
        }
        teams(hide);
    }

    /** On the player's own thread. */
    private void show(Player player, String id, Map<String, Object> data, boolean refresh) {
        TextDisplay tag = shown.get(player.getUniqueId());
        String made = tag == null ? null : tag.getPersistentDataContainer().get(key, PersistentDataType.STRING);
        boolean riding = tag != null && tag.isValid() && player.getPassengers().contains(tag) && id.equals(made);
        if (!riding) {
            if (tag != null) {
                take(player.getUniqueId());
            }
            if (player.isDead() || !player.isValid()) {
                return;
            }
            tag = player.getWorld().spawn(player.getLocation(), TextDisplay.class, entity -> {
                entity.setPersistent(false);
                entity.getPersistentDataContainer().set(key, PersistentDataType.STRING, id);
                style(entity, data);
                entity.text(StudioText.render(String.join("<newline>", StudioText.lines(data, "lines")), player));
            });
            if (!player.addPassenger(tag)) {
                tag.remove();
                return;
            }
            if (!Boolean.TRUE.equals(data.get("seeOwn"))) {
                player.hideEntity(plugin, tag);
            }
            shown.put(player.getUniqueId(), tag);
            return;
        }
        if (refresh) {
            tag.text(StudioText.render(String.join("<newline>", StudioText.lines(data, "lines")), player));
        }
        if (!Boolean.FALSE.equals(data.get("hideWhenSneaking"))) {
            tag.setTextOpacity(player.isSneaking() ? (byte) 64 : (byte) -1);
            tag.setSeeThrough(!player.isSneaking() && Boolean.TRUE.equals(data.get("seeThrough")));
        }
    }

    private static void style(TextDisplay entity, Map<String, Object> data) {
        entity.setBillboard(Display.Billboard.CENTER);
        entity.setShadowed(Boolean.TRUE.equals(data.get("shadow")));
        entity.setSeeThrough(Boolean.TRUE.equals(data.get("seeThrough")));
        if (Boolean.FALSE.equals(data.get("background"))) {
            entity.setDefaultBackground(false);
            entity.setBackgroundColor(Color.fromARGB(0, 0, 0, 0));
        }
        float scale = (float) Math.max(0.1, Math.min(4.0, data.get("scale") instanceof Double one ? one : 1.0));
        float height = (float) Math.max(-2.0, Math.min(4.0, data.get("height") instanceof Double one ? one : 0.3));
        entity.setTransformation(new Transformation(new Vector3f(0, height, 0), new AxisAngle4f(), new Vector3f(scale, scale, scale), new AxisAngle4f()));
    }

    /** Puts {@code names} in the hiding team on every viewer's scoreboard, and takes out who no longer needs it. */
    private void teams(Set<String> names) {
        Set<Scoreboard> boards = new HashSet<>();
        boards.add(Bukkit.getScoreboardManager().getMainScoreboard());
        for (Player viewer : Bukkit.getOnlinePlayers()) {
            boards.add(viewer.getScoreboard());
        }
        Set<String> gone = new HashSet<>(hidden);
        gone.removeAll(names);
        for (Scoreboard board : boards) {
            Team team = board.getTeam(TEAM);
            if (team == null) {
                if (names.isEmpty()) {
                    continue;
                }
                team = board.registerNewTeam(TEAM);
                team.setOption(Team.Option.NAME_TAG_VISIBILITY, Team.OptionStatus.NEVER);
            }
            for (String name : gone) {
                team.removeEntry(name);
            }
            for (String name : names) {
                Team holder = board.getEntryTeam(name);
                if (holder == null) {
                    team.addEntry(name);
                }
            }
        }
        hidden.clear();
        hidden.addAll(names);
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        take(event.getPlayer().getUniqueId());
    }

    private void take(UUID id) {
        TextDisplay tag = shown.remove(id);
        if (tag != null && tag.isValid()) {
            tag.getScheduler().run(plugin, task -> tag.remove(), null);
        }
    }

    /** When the plugin turns off: nothing can be scheduled any more, so this runs right here. */
    void stop() {
        nametags = List.of();
        for (TextDisplay tag : shown.values()) {
            try {
                if (tag.isValid()) {
                    tag.remove();
                }
            } catch (RuntimeException otherThread) {
                // Folia: not this region's entity. It isn't saved, so it goes with its chunk.
            }
        }
        shown.clear();
        try {
            teams(Set.of());
        } catch (RuntimeException late) {
            // Scoreboards may already be gone at shutdown.
        }
    }
}
