package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.logging.Level;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.server.ServerLoadEvent;
import org.bukkit.command.Command;
import org.bukkit.command.SimpleCommandMap;
import io.papermc.paper.threadedregions.scheduler.ScheduledTask;
import java.util.concurrent.TimeUnit;
import org.bukkit.plugin.java.JavaPlugin;

public final class MonolabPlugin extends JavaPlugin implements Listener {
    private PaperPregen pregen;
    private static final int MOST_ARGS = 40;

    private static final long LIVE_TICKS = 20L;
    private static final long MOVE_TICKS = 10L;

    private static final long PERF_TICKS = 20L * 60L;

    private EventLog log;
    private NetMeter meter;
    private BlockLog blocks;
    private BlockBook book;
    private SceneLog scene;
    private ItemLog items;
    private Rollbacks<org.bukkit.block.data.BlockData> rollbacks;
    private HistoryStore history;
    private ScheduledTask flusher;

    private ScheduledTask liveTask;
    private ScheduledTask moveTask;
    private ScheduledTask watchTask;
    private LiveWatch watch;
    private ScheduledTask perfTask;
    private ScheduledTask mapTask;
    private ScheduledTask studioTask;
    private Studio studio;
    private StudioFeatures studioFeatures;
    private StudioLive studioLive;
    private ScheduledTask studioTick;
    private ScheduledTask studioSecond;
    private ScheduledTask studioSave;
    private StudioActions studioActions;
    private StudioItems studioItems;
    private StudioHolograms studioHolograms;
    private ScheduledTask studioHologramTick;
    private StudioNametags studioNametags;
    private PlayerHistory playerHistory;
    private ScheduledTask playerHistoryFlush;
    private ScheduledTask studioNametagTick;
    private StudioCommands studioCommands;
    private StudioNpcs studioNpcs;
    private ScheduledTask studioNpcTick;
    private StudioModels studioModels;
    private StudioMobs studioMobs;
    private ScheduledTask studioMobTick;
    private StudioBlocks studioBlocks;
    private StudioFurniture studioFurniture;
    private ScheduledTask studioModelTick;
    private StudioAdvancements studioAdvancements;
    private StudioRules studioRules;
    private StudioPack studioPack;
    private ScheduledTask studioPackTask;
    private StudioHeldItems studioHeldItems;
    private StudioTests studioTests;
    private StudioShops studioShops;
    private StudioSteps studioSteps;
    private StudioQuests studioQuests;
    private StudioStructures studioStructures;
    private MapRender map;
    private int liveCount;
    private boolean chunkListBroken;
    private boolean inventoriesBroken;

    private boolean started;

    @Override
    public void onEnable() {
        if (getServer().getWorlds().isEmpty()) {
            getServer().getPluginManager().registerEvents(new Listener() {
                @EventHandler
                public void onServerLoaded(ServerLoadEvent event) {
                    if (!started) {
                        start();
                        onLoaded(event);
                    }
                }
            }, this);
            return;
        }
        start();
    }

    @Override
    public org.bukkit.generator.ChunkGenerator getDefaultWorldGenerator(String worldName, String id) {
        return StudioWorlds.mainGenerator(eventFolder().resolve("studio"), id,
                ref -> studioBlocks == null ? null : studioBlocks.stateOf(ref),
                message -> getLogger().warning(message));
    }

    private void start() {
        started = true;
        log = new EventLog(
                eventFolder(),
                (message, error) -> getLogger().log(Level.WARNING, message, error));
        getServer().getPluginManager().registerEvents(this, this);
        RelayPeers peers = new RelayPeers(eventFolder());
        getServer().getPluginManager().registerEvents(new RelayAddress(peers), this);
        meter = new NetMeter(this::portListener, peers, (message, trouble) -> getLogger().log(Level.INFO, message, trouble));
        history = new HistoryStore(eventFolder(), url -> {
            Class.forName("org.sqlite.JDBC");
            return java.sql.DriverManager.getConnection(url);
        }, (message, error) -> getLogger().log(Level.WARNING, message, error));
        history.open();
        book = new BlockBook(history, eventFolder(), (message, error) -> getLogger().log(Level.WARNING, message, error));
        blocks = new BlockLog(this, book);
        getServer().getPluginManager().registerEvents(blocks, this);
        scene = new SceneLog(this, new SceneBook(eventFolder(), (message, error) -> getLogger().log(Level.WARNING, message, error)));
        getServer().getPluginManager().registerEvents(scene, this);
        items = new ItemLog(this, book);
        getServer().getPluginManager().registerEvents(items, this);
        rollbacks = new Rollbacks<>(new PaperLand.Lands(this), eventFolder(), history, book, (message, error) -> getLogger().log(Level.WARNING, message, error));
        rollbacks.start();
        Reports reports = new Reports(this, eventFolder(), (message, error) -> getLogger().log(Level.WARNING, message, error));
        getServer().getPluginManager().registerEvents(reports, this);
        reports.start();
        pregen = new PaperPregen(this, eventFolder(), (message, error) -> getLogger().log(Level.WARNING, message, error));
        pregen.start();
        MonolabApi.serverThread(task -> getServer().getGlobalRegionScheduler().execute(this, task));
        flusher =
                getServer()
                        .getAsyncScheduler()
                        .runAtFixedRate(this, task -> {
                            log.flush();
                            blocks.flush();
                            scene.flush();
                        }, 1, 1, TimeUnit.SECONDS);
        liveTask =
                getServer()
                        .getGlobalRegionScheduler()
                        .runAtFixedRate(this, task -> snapshot(), LIVE_TICKS, LIVE_TICKS);
        perfTask =
                getServer()
                        .getGlobalRegionScheduler()
                        .runAtFixedRate(this, task -> logPerf(), PERF_TICKS, PERF_TICKS);
        moveTask =
                getServer()
                        .getGlobalRegionScheduler()
                        .runAtFixedRate(this, task -> {
                            blocks.sample(getServer().getOnlinePlayers());
                            scene.sample(getServer().getOnlinePlayers());
                        }, MOVE_TICKS, MOVE_TICKS);
        PlayerDriver driver = new PlayerDriver(this, (message, error) -> getLogger().log(Level.WARNING, message, error));
        getServer().getPluginManager().registerEvents(driver, this);
        watch = new LiveWatch(this, eventFolder(), driver, (message, error) -> getLogger().log(Level.WARNING, message, error));
        rollbacks.shows(watch::changed);
        watch.listen();
        getServer().getPluginManager().registerEvents(watch, this);
        watchTask =
                getServer()
                        .getGlobalRegionScheduler()
                        .runAtFixedRate(this, task -> watchTick(), LiveWatch.TICKS, LiveWatch.TICKS);
        startMap();
        startStudio();
        getLogger().info("Starting the Monolab monitor: " + eventFolder());
    }

    @Override
    public void onDisable() {
        if (pregen != null) {
            pregen.stop();
        }
        if (meter != null) {
            meter.stop();
        }
        if (flusher != null) {
            flusher.cancel();
        }
        if (rollbacks != null) {
            rollbacks.stop();
        }
        if (items != null) {
            items.stop();
        }
        if (liveTask != null) {
            liveTask.cancel();
        }
        if (moveTask != null) {
            moveTask.cancel();
        }
        if (watchTask != null) {
            watchTask.cancel();
        }
        if (watch != null) {
            watch.stop();
        }
        if (perfTask != null) {
            perfTask.cancel();
        }
        if (mapTask != null) {
            mapTask.cancel();
        }
        if (studioTask != null) {
            studioTask.cancel();
        }
        if (studioTick != null) {
            studioTick.cancel();
        }
        if (studioSecond != null) {
            studioSecond.cancel();
        }
        if (studioSave != null) {
            studioSave.cancel();
        }
        if (studioCommands != null) {
            studioCommands.stop();
        }
        if (studioItems != null) {
            studioItems.stop();
        }
        if (studioActions != null) {
            studioActions.save();
        }
        if (studio != null) {
            studio.stop();
        }
        if (studioFeatures != null) {
            studioFeatures.stop();
        }
        if (studioHologramTick != null) {
            studioHologramTick.cancel();
        }
        if (studioNametagTick != null) {
            studioNametagTick.cancel();
        }
        if (studioNpcTick != null) {
            studioNpcTick.cancel();
        }
        if (studioNpcs != null) {
            studioNpcs.stop();
        }
        if (studioBlocks != null) {
            studioBlocks.stop();
        }
        if (StudioCosmetics.get() != null) {
            StudioCosmetics.get().stop();
        }
        if (StudioTrades.get() != null) {
            StudioTrades.get().stop();
        }
        if (studioSteps != null) {
            studioSteps.stop();
            studioSteps = null;
        }
        if (studioShops != null) {
            studioShops.stop();
        }
        if (StudioEnchants.get() != null) {
            StudioEnchants.get().stop();
        }
        if (studioFurniture != null) {
            studioFurniture.stop();
        }
        if (studioModelTick != null) {
            studioModelTick.cancel();
        }
        if (studioMobTick != null) {
            studioMobTick.cancel();
        }
        if (studioMobs != null) {
            studioMobs.stop();
        }
        if (studioModels != null) {
            studioModels.stop();
        }
        StudioExpansions.uninstall();
        if (studioHolograms != null) {
            studioHolograms.stop();
        }
        if (studioNametags != null) {
            studioNametags.stop();
        }
        if (playerHistoryFlush != null) {
            playerHistoryFlush.cancel();
        }
        if (playerHistory != null) {
            playerHistory.stop();
        }
        if (studioPackTask != null) {
            studioPackTask.cancel();
        }
        if (studioPack != null) {
            studioPack.stop();
        }
        if (studioTests != null) {
            studioTests.stop();
        }
        if (studioHeldItems != null) {
            studioHeldItems.stop();
        }
        if (studioQuests != null) {
            studioQuests.stop();
        }
        if (studioStructures != null) {
            studioStructures.stop();
        }
        if (studioLive != null) {
            studioLive.stop();
        }
        if (map != null) {
            map.stop();
        }
        if (log == null) {
            return;
        }
        log.setLive(new Json()
                .put("at", System.currentTimeMillis())
                .raw("players", "[]")
                .end());
        log.flush();
        if (blocks != null) {
            blocks.flush();
            history.close();
        }
    }

    private void startMap() {
        map = new MapRender(
                getServer().getWorldContainer().toPath().toAbsolutePath(),
                eventFolder().resolve("map"),
                (message, error) -> getLogger().log(Level.WARNING, message, error));
        for (org.bukkit.block.BlockType type : io.papermc.paper.registry.RegistryAccess.registryAccess()
                .getRegistry(io.papermc.paper.registry.RegistryKey.BLOCK)) {
            try {
                org.bukkit.block.data.BlockData data = type.createBlockData();
                String key = type.getKey().toString();
                map.color(key, data.getMapColor().asRGB());
                if (data instanceof org.bukkit.block.data.Orientable orientable) {
                    for (org.bukkit.Axis axis : orientable.getAxes()) {
                        org.bukkit.block.data.Orientable turned = (org.bukkit.block.data.Orientable) data.clone();
                        turned.setAxis(axis);
                        map.color("Block{" + key + "}[axis=" + axis.name().toLowerCase(java.util.Locale.ROOT) + "]",
                                turned.getMapColor().asRGB());
                    }
                }
            } catch (RuntimeException skipped) {
            }
        }
        map.game(getServer().getMinecraftVersion());
        map.start();
        PaperChunks source = new PaperChunks();
        MapRender running = map;
        mapTask = getServer().getGlobalRegionScheduler().runAtFixedRate(this, task -> running.live().tick(source), 1L, 1L);
    }

    private void startStudio() {
        studio = new Studio(
                eventFolder().resolve("studio"),
                getPluginMeta().getVersion(),
                (message, error) -> getLogger().log(Level.WARNING, message, error),
                task -> getServer().getGlobalRegionScheduler().execute(this, task));
        studioFeatures = new StudioFeatures(this, (message, error) -> getLogger().log(Level.WARNING, message, error));
        studioFeatures.register(studio);
        getServer().getPluginManager().registerEvents(studioFeatures, this);
        studioTick = getServer().getGlobalRegionScheduler().runAtFixedRate(
                this, task -> studioFeatures.tick(), StudioFeatures.TICK_EVERY, StudioFeatures.TICK_EVERY);
        studioLive = new StudioLive(eventFolder().resolve("studio"), studio, (message, error) -> getLogger().log(Level.WARNING, message, error));
        studioLive.start();
        studioHeldItems = new StudioHeldItems(this, eventFolder().resolve("studio"), (message, error) -> getLogger().log(Level.WARNING, message, error));
        studioHeldItems.start();
        studioFeatures.onEvents(studioLive::broadcast);
        java.util.function.BiConsumer<String, Throwable> warn = (message, error) -> getLogger().log(Level.WARNING, message, error);
        studioActions = new StudioActions(this, eventFolder().resolve("studio"), warn);
        studioActions.functions(studio);
        studioAdvancements = new StudioAdvancements(this, studio, studioActions, eventFolder().resolve("studio"), warn);
        studioAdvancements.register();
        getServer().getPluginManager().registerEvents(studioAdvancements, this);
        studioItems = new StudioItems(this, studioActions, studio);
        studioCommands = new StudioCommands(this, studioActions, studioItems, studio, warn);
        studioRules = new StudioRules(this, studioActions, studio, warn);
        StudioExpansions.install(this, studioRules, warn);
        studioTests = new StudioTests(this, eventFolder().resolve("studio"), studioRules, warn);
        studioTests.start();
        studioBlocks = new StudioBlocks(this, studio, studioActions, warn);
        studioFurniture = new StudioFurniture(this, studio, studioActions, warn);
        StudioBlocks blocks = studioBlocks;
        StudioFurniture furniture = studioFurniture;
        studioActions.connect(ref -> {
            org.bukkit.inventory.ItemStack made = studioItems.stack(ref);
            if (made == null) {
                made = blocks.stack(ref);
            }
            if (made == null) {
                made = furniture.stack(ref);
            }
            return made != null ? made : StudioBootstrap.painting(ref);
        }, studioCommands::open);
        studioItems.register();
        studioCommands.register();
        studioRules.register();
        studioBlocks.itemData(studioItems::dataOf);
        studioBlocks.register();
        getServer().getPluginManager().registerEvents(studioBlocks, this);
        studioFurniture.register();
        getServer().getPluginManager().registerEvents(studioFurniture, this);
        try {
            getServer().getPluginManager().registerEvents(new StudioPicks(studioBlocks, studioFurniture), this);
        } catch (LinkageError old) {
        }
        StudioLoot studioLoot = new StudioLoot(studioActions, studio);
        studioLoot.register();
        getServer().getPluginManager().registerEvents(studioLoot, this);
        StudioEnchants studioEnchants = new StudioEnchants(this, studioActions, studio);
        studioEnchants.register();
        StudioBootstrap.feature(studio);
        StudioBiomes.feature(studio);
        getServer().getPluginManager().registerEvents(studioEnchants, this);
        StudioTrades studioTrades = new StudioTrades(studioActions, studio);
        studioTrades.register();
        getServer().getPluginManager().registerEvents(studioTrades, this);
        studioShops = new StudioShops(this, studioActions, studio);
        studioShops.register();
        studioSteps = new StudioSteps(this, studioActions, eventFolder().resolve("studio"), warn);
        studioSteps.register();
        getServer().getPluginManager().registerEvents(studioShops, this);
        StudioCosmetics studioCosmetics = new StudioCosmetics(this, studioActions, studio);
        studioCosmetics.register();
        getServer().getPluginManager().registerEvents(studioCosmetics, this);
        new StudioGlyphs(studio, eventFolder().resolve("studio"), warn).register();
        new StudioDialogs(studio, studioActions, warn).register();
        new StudioWorlds(studio, warn, blocks::stateOf).register();
        studioNpcs = new StudioNpcs(this, studio, studioActions, warn);
        studioNpcs.register();
        getServer().getPluginManager().registerEvents(studioNpcs, this);
        studioNpcTick = getServer().getGlobalRegionScheduler().runAtFixedRate(
                this, task -> studioNpcs.tick(), StudioNpcs.TICK_EVERY, StudioNpcs.TICK_EVERY);
        studioHolograms = new StudioHolograms(this, studio, studioActions, warn);
        studioHolograms.register();
        getServer().getPluginManager().registerEvents(studioHolograms, this);
        studioHologramTick = getServer().getGlobalRegionScheduler().runAtFixedRate(
                this, task -> studioHolograms.tick(), StudioHolograms.TICK_EVERY, StudioHolograms.TICK_EVERY);
        playerHistory = new PlayerHistory(this, eventFolder(), warn);
        playerHistory.register(studioActions);
        getServer().getPluginManager().registerEvents(playerHistory, this);
        playerHistoryFlush = getServer().getAsyncScheduler().runAtFixedRate(
                this, task -> playerHistory.flush(), 60, 60, java.util.concurrent.TimeUnit.SECONDS);
        studioNametags = new StudioNametags(this, warn);
        studioNametags.register(studio);
        getServer().getPluginManager().registerEvents(studioNametags, this);
        studioNametagTick = getServer().getGlobalRegionScheduler().runAtFixedRate(
                this, task -> studioNametags.tick(), StudioNametags.TICK_EVERY, StudioNametags.TICK_EVERY);
        studioModels = new StudioModels(this, studio, studioActions, eventFolder().resolve("studio"), warn);
        studioModels.register();
        getServer().getPluginManager().registerEvents(studioModels, this);
        studioModelTick = getServer().getGlobalRegionScheduler().runAtFixedRate(
                this, task -> studioModels.tick(), StudioModels.TICK_EVERY, StudioModels.TICK_EVERY);
        studioMobs = new StudioMobs(this, studio, studioActions, warn);
        studioMobs.register();
        getServer().getPluginManager().registerEvents(studioMobs, this);
        studioMobTick = getServer().getGlobalRegionScheduler().runAtFixedRate(
                this, task -> studioMobs.tick(), StudioMobs.TICK_EVERY, StudioMobs.TICK_EVERY);
        studioQuests = new StudioQuests(this, studioActions, studio, studioMobs::idOf, studioNpcs::idOf);
        studioQuests.register();
        getServer().getPluginManager().registerEvents(studioQuests, this);
        studioStructures = new StudioStructures(this, studioActions, studio, eventFolder().resolve("studio"));
        studioStructures.register();
        studioRules.onTraces(studioLive::broadcast);
        getServer().getPluginManager().registerEvents(studioItems, this);
        getServer().getPluginManager().registerEvents(studioCommands, this);
        getServer().getPluginManager().registerEvents(studioRules, this);
        studioRules.started();
        studioSecond = getServer().getGlobalRegionScheduler().runAtFixedRate(this, task -> studioRules.second(), 20L, 20L);
        studioPack = new StudioPack(this, eventFolder().resolve("studio"), warn);
        getServer().getPluginManager().registerEvents(studioPack, this);
        StudioMessages.register(this, studioFeatures::messages);
        StudioPack pack = studioPack;
        studioPackTask = getServer().getAsyncScheduler().runAtFixedRate(this, task -> pack.check(), 1, 3, java.util.concurrent.TimeUnit.SECONDS);
        studioSave = getServer().getAsyncScheduler().runAtFixedRate(this, task -> studioActions.save(), 30, 30, TimeUnit.SECONDS);
        studioTask = getServer().getAsyncScheduler().runAtFixedRate(this, task -> studio.poll(), 1, 2, TimeUnit.SECONDS);
    }

    private final class PaperChunks implements MapLive.Source {
        private final java.util.Map<org.bukkit.Material, Object[]> materials = new java.util.EnumMap<>(org.bukkit.Material.class);
        private final java.util.Map<org.bukkit.block.Biome, String> biomes = new java.util.IdentityHashMap<>();

        @Override
        public java.util.List<Object[]> players() {
            java.util.List<Object[]> out = new java.util.ArrayList<>();
            for (org.bukkit.World world : getServer().getWorlds()) {
                String dimension = world.getKey().toString();
                for (Player player : world.getPlayers()) {
                    Location spot = player.getLocation();
                    out.add(new Object[] {dimension, spot.getBlockX(), spot.getBlockZ()});
                }
            }
            return out;
        }

        private org.bukkit.World worldOf(String dimension) {
            for (org.bukkit.World world : getServer().getWorlds()) {
                if (dimension.equals(world.getKey().toString())) {
                    return world;
                }
            }
            return null;
        }

        @Override
        public boolean later(String dimension, int cx, int cz, java.util.function.Consumer<MapLive.Reader> ready) {
            if (!Regions.FOLIA) {
                return false;
            }
            org.bukkit.World world = worldOf(dimension);
            if (world == null || !world.isChunkLoaded(cx, cz)) {
                return false;
            }
            getServer().getRegionScheduler().execute(MonolabPlugin.this, world, cx, cz, () -> {
                MapLive.Reader reader = read(world, cx, cz);
                if (reader != null) {
                    getServer().getGlobalRegionScheduler().execute(MonolabPlugin.this, () -> ready.accept(reader));
                }
            });
            return true;
        }

        @Override
        public MapLive.Reader chunk(String dimension, int cx, int cz) {
            org.bukkit.World world = Regions.FOLIA ? null : worldOf(dimension);
            return world == null ? null : read(world, cx, cz);
        }

        private MapLive.Reader read(org.bukkit.World world, int cx, int cz) {
            if (!world.isChunkLoaded(cx, cz)) {
                return null;
            }
            org.bukkit.ChunkSnapshot snap = world.getChunkAt(cx, cz).getChunkSnapshot(true, true, false);
            int minY = world.getMinHeight();
            int maxY = world.getMaxHeight();
            return new MapLive.Reader() {
                @Override
                public int minY() {
                    return minY;
                }

                @Override
                public int top(int x, int z) {
                    int y = Math.min(snap.getHighestBlockYAt(x, z), maxY - 1);
                    return y < minY ? Integer.MIN_VALUE : y;
                }

                private Object[] kind(int x, int y, int z) {
                    return materials.computeIfAbsent(snap.getBlockType(x, y, z), material -> {
                        boolean wet = false;
                        try {
                            wet = material.isBlock() && material.createBlockData() instanceof org.bukkit.block.data.Waterlogged;
                        } catch (RuntimeException legacy) {
                        }
                        return new Object[] {material.getKey().toString(), wet};
                    });
                }

                @Override
                public String block(int x, int y, int z) {
                    return (String) kind(x, y, z)[0];
                }

                @Override
                public boolean water(int x, int y, int z) {
                    return (Boolean) kind(x, y, z)[1]
                            && snap.getBlockData(x, y, z) instanceof org.bukkit.block.data.Waterlogged logged
                            && logged.isWaterlogged();
                }

                @Override
                public String biome(int x, int y, int z) {
                    return biomes.computeIfAbsent(snap.getBiome(x, y, z), biome -> biome.getKey().toString());
                }

                @Override
                public int light(int x, int y, int z) {
                    return y < minY || y >= maxY ? 0 : snap.getBlockEmittedLight(x, y, z);
                }
            };
        }
    }

    private Path eventFolder() {
        return getDataFolder().toPath();
    }

    @EventHandler
    public void onTickEnd(com.destroystokyo.paper.event.server.ServerTickEndEvent event) {
        JvmStats.tick((long) (event.getTickDuration() * 1_000_000.0));
    }

    @EventHandler
    public void onLoaded(ServerLoadEvent event) {
        try {
            dumpCommands();
        } catch (Throwable trouble) {
            getLogger().log(Level.WARNING, "Couldn't read the command list", trouble);
        }
    }

    private void dumpCommands() {
        if (!(getServer().getCommandMap() instanceof SimpleCommandMap map)) {
            return;
        }
        var console = getServer().getConsoleSender();
        var out = new java.util.ArrayList<String>();
        for (var entry : map.getKnownCommands().entrySet()) {
            String key = entry.getKey();
            if (key.indexOf(':') >= 0) {
                continue;
            }
            Command command = entry.getValue();
            java.util.List<String> args = java.util.List.of();
            try {
                var found = map.tabComplete(console, key + " ");
                if (found != null) {
                    args = found.size() > MOST_ARGS ? found.subList(0, MOST_ARGS) : found;
                }
            } catch (Throwable ignored) {
            }
            String usage = command.getUsage();
            if (usage != null && usage.startsWith("/")) {
                usage = usage.substring(1);
            }
            out.add(new Json()
                    .put("name", key)
                    .put("usage", usage == null || usage.isBlank() ? null : usage)
                    .put("from", sourceOf(command))
                    .put("args", args)
                    .end());
        }
        CommandDump.write(
                eventFolder(),
                "commands",
                out,
                (message, error) -> getLogger().log(Level.WARNING, message, error));
    }

    private String sourceOf(Command command) {
        if (command instanceof org.bukkit.command.PluginCommand plugin) {
            return plugin.getPlugin().getName();
        }
        return null;
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDeath(PlayerDeathEvent event) {
        EventLog now = log;
        Player player = event.getEntity();
        Location spot = player.getLocation();
        if (now == null || spot.getWorld() == null) {
            return;
        }
        var said = event.deathMessage();
        now.death(player.getName(), player.getUniqueId(), spot.getWorld().getKey().toString(), spot.getX(), spot.getY(), spot.getZ(),
                said == null ? "" : net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(said));
    }

    private void logPerf() {
        if (!AddonConfig.on("performance-log")) {
            return;
        }
        Runtime runtime = Runtime.getRuntime();
        long usedMib = (runtime.totalMemory() - runtime.freeMemory()) / (1024 * 1024);
        log.add(new Json()
                .put("at", System.currentTimeMillis())
                .put("kind", "perf")
                .put("tps", Math.round(getServer().getTPS()[0] * 100.0) / 100.0)
                .put("mspt", Math.round(getServer().getAverageTickTime() * 100.0) / 100.0)
                .put("memoryMib", usedMib)
                .put("players", getServer().getOnlinePlayers().size())
                .put("chunks", loadedChunks())
                .put("entities", loadedEntities())
                .end());
    }

    private void watchTick() {
        watch.check();
        if (!watch.on()) {
            return;
        }
        watch.publish(watch.snapshot(getServer().getOnlinePlayers()));
    }

    private Object portListener() throws ReflectiveOperationException {
        Object server = getServer().getClass().getMethod("getServer").invoke(getServer());
        return server.getClass().getMethod("getConnection").invoke(server);
    }

    private void measureNet() {
        java.util.List<NetMeter.Who> people = new java.util.ArrayList<>();
        for (Player player : getServer().getOnlinePlayers()) {
            try {
                people.add(new NetMeter.Who(player.getName(), BlockPackets.listenerOf(player), player.getPing()));
            } catch (RuntimeException | LinkageError unreal) {
                continue;
            }
        }
        log.setNet(meter.second(people));
    }

    private void snapshot() {
        Runtime runtime = Runtime.getRuntime();
        long usedMib = (runtime.totalMemory() - runtime.freeMemory()) / (1024 * 1024);
        long maxMib = runtime.maxMemory() / (1024 * 1024);
        StringBuilder people = new StringBuilder("[");
        boolean head = true;
        for (Player player : getServer().getOnlinePlayers()) {
            if (!head) {
                people.append(',');
            }
            head = false;
            Location spot = player.getLocation();
            Json one = new Json().put("name", player.getName());
            if (spot.getWorld() != null) {
                one.put("world", spot.getWorld().getName());
            }
            people.append(one.put("x", spot.getX())
                    .put("y", spot.getY())
                    .put("z", spot.getZ())
                    .put("health", Math.round(player.getHealth()))
                    .put("food", player.getFoodLevel())
                    .put("ping", player.getPing())
                    .end());
        }
        people.append(']');
        measureNet();
        EntityTally tally = tallyEntities();
        if (!inventoriesBroken && liveCount % LoadedChunks.EVERY_SECONDS == 0 && AddonConfig.on("inventories")) {
            try {
                log.setInventories(inventories());
            } catch (RuntimeException | LinkageError trouble) {
                inventoriesBroken = true;
                getLogger().log(Level.INFO, "Player inventories aren't available on this server; skipping them.", trouble);
            }
        }
        if (!chunkListBroken && liveCount++ % LoadedChunks.EVERY_SECONDS == 0) {
            try {
                log.setLoaded(loadedChunkList());
            } catch (RuntimeException unsupported) {
                chunkListBroken = true;
                getLogger().log(Level.INFO, "Loaded chunk list isn't available on this server; skipping it.", unsupported);
            }
        }
        log.setLive(new Json()
                .put("at", System.currentTimeMillis())
                .put("tps", Math.round(getServer().getTPS()[0] * 100.0) / 100.0)
                .put("mspt", Math.round(getServer().getAverageTickTime() * 100.0) / 100.0)
                .put("memoryMib", usedMib)
                .put("maxMemoryMib", maxMib)
                .put("chunks", loadedChunks())
                .put("entities", tally.total())
                .raw("entityKinds", tally.kindsJson())
                .raw("hotspots", tally.hotspotsJson())
                .raw("worlds", tally.worldsJson())
                .raw("players", people.toString())
                .raw("jvm", JvmStats.json())
                .end());
    }

private String inventories() {
        Inventories all = new Inventories();
        for (Player player : getServer().getOnlinePlayers()) {
            all.player(player.getName(), player.getUniqueId().toString());
            org.bukkit.inventory.PlayerInventory bag = player.getInventory();
            for (int at = 0; at < bag.getSize(); at++) {
                org.bukkit.inventory.ItemStack stack = bag.getItem(at);
                if (stack != null && !stack.getType().isAir()) {
                    all.bag(at, stack.getType().getKey().toString(), stack.getAmount(), damageOf(stack));
                }
            }
            org.bukkit.inventory.Inventory ender = player.getEnderChest();
            for (int at = 0; at < ender.getSize(); at++) {
                org.bukkit.inventory.ItemStack stack = ender.getItem(at);
                if (stack != null && !stack.getType().isAir()) {
                    all.ender(at, stack.getType().getKey().toString(), stack.getAmount(), damageOf(stack));
                }
            }
        }
        return all.json();
    }

    private static int damageOf(org.bukkit.inventory.ItemStack stack) {
        if (stack.hasItemMeta() && stack.getItemMeta() instanceof org.bukkit.inventory.meta.Damageable meta) {
            return meta.getDamage();
        }
        return 0;
    }

    private EntityTally tallyEntities() {
        EntityTally tally = new EntityTally();
        for (org.bukkit.World world : getServer().getWorlds()) {
            java.util.List<org.bukkit.entity.Entity> entities = world.getEntities();
            tally.world(world.getName(), world.getLoadedChunks().length, entities.size());
            for (org.bukkit.entity.Entity entity : entities) {
                Location spot = entity.getLocation();
                tally.add(world.getName(), typeId(entity), spot.getBlockX() >> 4, spot.getBlockZ() >> 4);
            }
        }
        return tally;
    }

    private static String typeId(org.bukkit.entity.Entity entity) {
        org.bukkit.entity.EntityType type = entity.getType();
        try {
            return type.getKey().toString();
        } catch (RuntimeException noKey) {
            return type.name().toLowerCase(java.util.Locale.ROOT);
        }
    }

    private String loadedChunkList() {
        LoadedChunks list = new LoadedChunks();
        for (org.bukkit.World world : getServer().getWorlds()) {
            for (org.bukkit.Chunk chunk : world.getLoadedChunks()) {
                list.add(world.getName(), chunk.getX(), chunk.getZ(), chunk.isForceLoaded());
            }
        }
        return list.json();
    }

    private long loadedChunks() {
        long total = 0;
        for (org.bukkit.World world : getServer().getWorlds()) {
            total += world.getLoadedChunks().length;
        }
        return total;
    }

    private long loadedEntities() {
        long total = 0;
        for (org.bukkit.World world : getServer().getWorlds()) {
            total += world.getEntities().size();
        }
        return total;
    }
}
