package com.github.chicodev11.monolab.addon;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Interaction;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.Transformation;
import org.joml.AxisAngle4f;
import org.joml.Vector3f;

/**
 * Studio holograms: floating text at a spot, one text display each. The entity is never saved into the world
 * (it goes when its chunk unloads), so a crash or a removed file leaves nothing behind; {@link #tick} puts it back
 * while the chunk is loaded and keeps {@code <online>}, {@code <max>} and {@code <tps>} fresh. Player placeholders
 * don't apply: everyone sees the same text.
 *
 * <p>{@code pages} (lists of lines) take turns every {@code pageSeconds}, or on a click with {@code clickToFlip};
 * {@code animation} moves the text in a loop the client smooths between the once-a-second steps; {@code actions}
 * run on a right click, which an invisible interaction entity over the text catches.
 */
final class StudioHolograms implements Listener {
    static final long TICK_EVERY = 20L;
    static final List<String> ANIMATIONS = List.of("none", "float", "bounce", "pulse", "sway", "spin");

    private final Plugin plugin;
    private final Studio studio;
    private final StudioActions actions;
    private final BiConsumer<String, Throwable> warn;
    private final NamespacedKey key;
    private volatile Map<String, Studio.Resource> holograms = Map.of();
    /** Per hologram id: the entity showing it, its click box, and the problem already reported (status.json is written once). */
    private final Map<String, TextDisplay> shown = new ConcurrentHashMap<>();
    private final Map<String, Interaction> boxes = new ConcurrentHashMap<>();
    private final Map<String, String> reported = new ConcurrentHashMap<>();
    /** The page each hologram shows and when it last turned (in ticks of this class). */
    private final Map<String, int[]> pages = new ConcurrentHashMap<>();
    private final Map<String, Long> cooldowns = new ConcurrentHashMap<>();
    private long seconds;

    StudioHolograms(Plugin plugin, Studio studio, StudioActions actions, BiConsumer<String, Throwable> warn) {
        this.plugin = plugin;
        this.studio = studio;
        this.actions = actions;
        this.warn = warn;
        this.key = new NamespacedKey(plugin, "hologram");
    }

    void register() {
        studio.add(new Studio.Feature() {
            @Override
            public String kind() {
                return "hologram";
            }

            @Override
            public void apply(List<Studio.Resource> resources) {
                Map<String, Studio.Resource> next = new java.util.HashMap<>();
                for (Studio.Resource one : resources) {
                    next.put(one.id(), one);
                }
                holograms = Map.copyOf(next);
                reported.clear();
                pages.clear();
                // Rebuilt from scratch: the next tick spawns what is there now.
                for (String id : List.copyOf(shown.keySet())) {
                    take(id);
                }
                tick();
            }
        });
    }

    /** The pages of a hologram: {@code pages} when it has any, else {@code lines} as the only one. */
    static List<List<String>> pagesOf(Map<String, Object> data) {
        List<List<String>> out = new ArrayList<>();
        if (data.get("pages") instanceof List<?> list) {
            for (Object one : list) {
                List<String> lines = new ArrayList<>();
                if (one instanceof List<?> raw) {
                    for (Object line : raw) {
                        lines.add(line instanceof String text ? text : "");
                    }
                } else if (one instanceof String text) {
                    lines.add(text);
                }
                if (!lines.isEmpty()) {
                    out.add(lines);
                }
            }
        }
        if (out.isEmpty()) {
            out.add(StudioText.lines(data, "lines"));
        }
        return out;
    }

    /** Every second on the global region thread: spawn what is missing in loaded chunks, turn pages, refresh the text. */
    void tick() {
        long now = seconds++;
        for (Studio.Resource one : holograms.values()) {
            Map<String, Object> data = one.data();
            World world = Bukkit.getWorld(StudioText.text(data, "world", "world"));
            if (world == null) {
                report(one.id(), "There is no world named \"" + StudioText.text(data, "world", "world") + "\".");
                continue;
            }
            if (!(data.get("x") instanceof Double x) || !(data.get("y") instanceof Double y) || !(data.get("z") instanceof Double z)) {
                report(one.id(), "\"x\", \"y\" and \"z\" are needed.");
                continue;
            }
            Location at = new Location(world, x, y, z);
            if (!world.isChunkLoaded(at.getBlockX() >> 4, at.getBlockZ() >> 4)) {
                continue;
            }
            List<List<String>> all = pagesOf(data);
            int every = StudioText.number(data, "pageSeconds", 5, 0, 3600);
            int[] page = pages.computeIfAbsent(one.id(), id -> new int[] {0, (int) now});
            if (all.size() > 1 && every > 0 && now - page[1] >= every) {
                page[0] = (page[0] + 1) % all.size();
                page[1] = (int) now;
            }
            page[0] = Math.min(page[0], all.size() - 1);
            String text = String.join("<newline>", all.get(page[0]));
            int lines = all.stream().mapToInt(List::size).max().orElse(1);
            Bukkit.getRegionScheduler().execute(plugin, at, () -> {
                try {
                    show(one.id(), data, at, text, lines, now);
                } catch (RuntimeException error) {
                    warn.accept("A studio hologram failed: " + one.id(), error);
                }
            });
        }
    }

    /** On the region thread of {@code at}. */
    private void show(String id, Map<String, Object> data, Location at, String text, int lines, long now) {
        TextDisplay entity = shown.get(id);
        Component rendered = StudioText.render(text, null);
        if (entity == null || !entity.isValid()) {
            entity = at.getWorld().spawn(at, TextDisplay.class, made -> {
                made.setPersistent(false);
                made.getPersistentDataContainer().set(key, PersistentDataType.STRING, id);
                made.text(rendered);
                style(made, data);
            });
            shown.put(id, entity);
        } else {
            // Placeholders and pages change; the rest only with the file, which respawns it.
            entity.text(rendered);
        }
        animate(entity, data, now);
        if (clickable(data) && (boxes.get(id) == null || !boxes.get(id).isValid())) {
            float scale = scaleOf(data);
            boxes.put(id, at.getWorld().spawn(at, Interaction.class, made -> {
                made.setPersistent(false);
                made.getPersistentDataContainer().set(key, PersistentDataType.STRING, id);
                made.setInteractionWidth((float) Math.max(0.5, StudioText.number(data, "clickWidth", 0, 0, 16) > 0
                        ? StudioText.number(data, "clickWidth", 0, 0, 16) : 1.5 * scale));
                made.setInteractionHeight(Math.max(0.3f, lines * 0.3f * scale));
                made.setResponsive(true);
            }));
        }
    }

    private static boolean clickable(Map<String, Object> data) {
        boolean flips = Boolean.TRUE.equals(data.get("clickToFlip")) && pagesOf(data).size() > 1;
        return flips || data.get("actions") instanceof List<?> list && !list.isEmpty();
    }

    private static float scaleOf(Map<String, Object> data) {
        return (float) Math.max(0.1, Math.min(10.0, data.get("scale") instanceof Double one ? one : 1.0));
    }

    private static void style(TextDisplay entity, Map<String, Object> data) {
        entity.setBillboard(billboard(StudioText.text(data, "billboard", "center")));
        entity.setShadowed(Boolean.TRUE.equals(data.get("shadow")));
        entity.setSeeThrough(Boolean.TRUE.equals(data.get("seeThrough")));
        if (Boolean.FALSE.equals(data.get("background"))) {
            entity.setDefaultBackground(false);
            entity.setBackgroundColor(Color.fromARGB(0, 0, 0, 0));
        }
        if (data.get("viewRange") instanceof Double range) {
            entity.setViewRange((float) (Math.max(1, Math.min(256, range)) / 64.0));
        }
        entity.setTransformation(pose(StudioText.text(data, "animation", "none"), 0, 1, scaleOf(data)));
    }

    /** Sets the pose one second ahead and lets the client slide there over that second. */
    private static void animate(TextDisplay entity, Map<String, Object> data, long now) {
        String animation = StudioText.text(data, "animation", "none").trim().toLowerCase(Locale.ROOT);
        if (animation.isEmpty() || animation.equals("none")) {
            return;
        }
        int cycle = StudioText.number(data, "animationSeconds", 4, animation.equals("spin") ? 4 : 2, 600);
        double phase = ((now + 1) % cycle) / (double) cycle;
        entity.setInterpolationDelay(0);
        entity.setInterpolationDuration((int) TICK_EVERY);
        entity.setTransformation(pose(animation, phase, cycle, scaleOf(data)));
    }

    /** The text's pose at {@code phase} (0..1) of an animation's loop. */
    static Transformation pose(String animation, double phase, int cycle, float scale) {
        double wave = Math.sin(phase * Math.PI * 2);
        Vector3f move = new Vector3f();
        AxisAngle4f turn = new AxisAngle4f();
        float size = scale;
        switch (animation.trim().toLowerCase(Locale.ROOT)) {
            case "float" -> move.y = (float) (0.15 * wave);
            case "bounce" -> move.y = (float) (0.35 * Math.abs(Math.sin(phase * Math.PI)));
            case "pulse" -> size = (float) (scale * (1 + 0.075 * (wave + 1)));
            case "sway" -> turn = new AxisAngle4f((float) Math.toRadians(10 * wave), 0, 0, 1);
            case "spin" -> turn = new AxisAngle4f((float) (phase * Math.PI * 2), 0, 1, 0);
            default -> {
            }
        }
        return new Transformation(move, turn, new Vector3f(size, size, size), new AxisAngle4f());
    }

    /** {@code center}, {@code fixed}, {@code vertical} or {@code horizontal}; anything else faces the player. */
    static Display.Billboard billboard(String name) {
        return switch (name.trim().toLowerCase(Locale.ROOT)) {
            case "fixed" -> Display.Billboard.FIXED;
            case "vertical" -> Display.Billboard.VERTICAL;
            case "horizontal" -> Display.Billboard.HORIZONTAL;
            default -> Display.Billboard.CENTER;
        };
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onInteract(PlayerInteractEntityEvent event) {
        clicked(event);
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onAtInteract(PlayerInteractAtEntityEvent event) {
        clicked(event);
    }

    private void clicked(PlayerInteractEntityEvent event) {
        Entity box = event.getRightClicked();
        if (!(box instanceof Interaction)) {
            return;
        }
        String id = box.getPersistentDataContainer().get(key, PersistentDataType.STRING);
        if (id == null) {
            return;
        }
        event.setCancelled(true);
        if (event.getHand() != EquipmentSlot.HAND || !StudioNpcs.firstOfClick(event.getPlayer(), box)) {
            return;
        }
        Studio.Resource one = holograms.get(id);
        if (one == null) {
            return;
        }
        Map<String, Object> data = one.data();
        Player player = event.getPlayer();
        int cooldown = StudioText.number(data, "cooldownSeconds", 0, 0, 24 * 60 * 60);
        if (cooldown > 0) {
            String slot = id + "/" + player.getUniqueId();
            long now = System.currentTimeMillis();
            if (cooldowns.getOrDefault(slot, 0L) > now) {
                return;
            }
            cooldowns.put(slot, now + cooldown * 1000L);
        }
        int[] page = pages.computeIfAbsent(id, any -> new int[] {0, (int) seconds});
        List<List<String>> all = pagesOf(data);
        if (Boolean.TRUE.equals(data.get("clickToFlip")) && all.size() > 1) {
            page[0] = (page[0] + 1) % all.size();
            page[1] = (int) seconds;
            TextDisplay entity = shown.get(id);
            if (entity != null && entity.isValid()) {
                String text = String.join("<newline>", all.get(page[0]));
                entity.getScheduler().run(plugin, task -> entity.text(StudioText.render(text, null)), null);
            }
        }
        actions.run(data.get("actions"), new StudioActions.Run(player, Map.of("hologram", id, "page", String.valueOf(page[0] + 1))));
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onDamage(EntityDamageEvent event) {
        if (event.getEntity() instanceof Interaction box && box.getPersistentDataContainer().has(key, PersistentDataType.STRING)) {
            event.setCancelled(true);
        }
    }

    private void report(String id, String problem) {
        if (!problem.equals(reported.put(id, problem))) {
            studio.problem("hologram", id, problem);
        }
    }

    private void take(String id) {
        for (Entity entity : new Entity[] {shown.remove(id), boxes.remove(id)}) {
            if (entity != null && entity.isValid()) {
                entity.getScheduler().run(plugin, task -> entity.remove(), null);
            }
        }
    }

    /** When the plugin turns off: nothing can be scheduled any more, so this runs right here. */
    void stop() {
        holograms = Map.of();
        List<Entity> all = new ArrayList<>(shown.values());
        all.addAll(boxes.values());
        for (Entity entity : all) {
            try {
                if (entity.isValid()) {
                    entity.remove();
                }
            } catch (RuntimeException otherThread) {
                // Folia: not this region's entity. It isn't saved, so it goes with its chunk.
            }
        }
        shown.clear();
        boxes.clear();
        reported.clear();
        pages.clear();
    }
}
