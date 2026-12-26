package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.common.Mod;
import net.neoforged.fml.loading.FMLPaths;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.server.ServerStartedEvent;
import net.neoforged.neoforge.event.server.ServerStoppingEvent;
import net.neoforged.neoforge.event.tick.ServerTickEvent;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@Mod(value = MonolabMod.ID, dist = {Dist.DEDICATED_SERVER})
public final class MonolabMod {
    public static final String ID = "monolab";

    private static final int LIVE_TICKS = 20;

    private static final int PERF_TICKS = 20 * 60;

    private static final Logger LOGGER = LoggerFactory.getLogger("Monolab");
    private boolean inventoriesBroken;
    private LiveFeed feed;
    private MojangWatch watch;
    private boolean watchBroken;
    private ModParts parts;

    public MonolabMod() {
        NeoForge.EVENT_BUS.register(this);
        WatchEvents.listen(() -> feed, () -> watch, () -> parts);
    }

    private EventLog log;
    private ScheduledExecutorService flusher;
    private int ticks;
    private MapRender map;
    private MojangChunks liveChunks;
    private final ChunkWatch chunks = new ChunkWatch();

    @SubscribeEvent
    public void onCommands(net.neoforged.neoforge.event.RegisterCommandsEvent event) {
        MojangReports.register(event.getDispatcher(), () -> parts);
        MojangPregen.register(event.getDispatcher(), () -> parts);
    }

    @SubscribeEvent
    public void onChunkLoad(net.neoforged.neoforge.event.level.ChunkEvent.Load event) {
        if (event.getLevel() instanceof ServerLevel level) {
            net.minecraft.world.level.ChunkPos pos = event.getChunk().getPos();
            chunks.load(worldName(level.getServer(), Bridge.dimensionId(level)), pos.getMinBlockX() >> 4, pos.getMinBlockZ() >> 4);
            if (feed != null) {
                feed.appeared(Bridge.dimensionId(level), pos.getMinBlockX() >> 4, pos.getMinBlockZ() >> 4);
            }
        }
    }

    @SubscribeEvent
    public void onChunkUnload(net.neoforged.neoforge.event.level.ChunkEvent.Unload event) {
        if (event.getLevel() instanceof ServerLevel level) {
            net.minecraft.world.level.ChunkPos pos = event.getChunk().getPos();
            chunks.unload(worldName(level.getServer(), Bridge.dimensionId(level)), pos.getMinBlockX() >> 4, pos.getMinBlockZ() >> 4);
        }
    }

    @SuppressWarnings("unchecked")
    private static java.util.Collection<Long> forcedOf(ServerLevel level) {
        for (String name : new String[] {"getForceLoadedChunks", "getForcedChunks"}) {
            try {
                Object got = ServerLevel.class.getMethod(name).invoke(level);
                if (got instanceof java.util.Collection<?> set) {
                    return (java.util.Collection<Long>) set;
                }
            } catch (ReflectiveOperationException | RuntimeException missing) {
            }
        }
        return java.util.List.of();
    }

    @SubscribeEvent(priority = net.neoforged.bus.api.EventPriority.LOWEST)
    public void onDeath(net.neoforged.neoforge.event.entity.living.LivingDeathEvent event) {
        EventLog now = log;
        if (now != null && event.getEntity() instanceof net.minecraft.server.level.ServerPlayer player) {
            if (parts != null) {
                parts.died(player, event.getSource().getLocalizedDeathMessage(player).getString());
            }
            now.death(player.getScoreboardName(), player.getUUID(), Bridge.dimensionId(Bridge.levelOf(player)),
                    player.getX(), player.getY(), player.getZ(), event.getSource().getLocalizedDeathMessage(player).getString());
        }
    }

    @SubscribeEvent
    public void onStarted(ServerStartedEvent event) {
        Path folder = FMLPaths.CONFIGDIR.get().resolve("monolab");
        log = new EventLog(folder, (message, error) -> LOGGER.warn(message, error));
        flusher = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "Monolab-flush");
            thread.setDaemon(true);
            return thread;
        });
        flusher.scheduleAtFixedRate(this::flushQuietly, 1, 1, TimeUnit.SECONDS);
        ticks = 0;
        LOGGER.info("Starting the Monolab monitor: {}", folder);
        MonolabApi.serverThread(event.getServer()::execute);
        dumpCommands(event.getServer(), folder);
        feed = new LiveFeed(folder, (message, error) -> LOGGER.warn(message, error));
        parts = ModParts.start(event.getServer(), folder, net.neoforged.fml.ModList.get().getModContainerById(ID)
                .map(one -> one.getModInfo().getVersion().toString()).orElse(""), feed, (message, error) -> LOGGER.warn(message, error));
        parts.whenResting(this::look);
        feed.listen();
        watch = new MojangWatch(feed, player -> parts == null ? null : parts.eyes().view(player));
        watchBroken = false;
        try {
            map = startMap(folder);
            liveChunks = new MojangChunks(event.getServer());
        } catch (Throwable trouble) {
            LOGGER.warn("Couldn't start the map", trouble);
        }
    }

    private MapRender startMap(Path folder) {
        MapRender map = new MapRender(
                Path.of("").toAbsolutePath(),
                folder.resolve("map"),
                (message, error) -> LOGGER.warn(message, error));
        for (net.minecraft.world.level.block.Block block : net.minecraft.core.registries.BuiltInRegistries.BLOCK) {
            for (net.minecraft.world.level.block.state.BlockState state : block.getStateDefinition().getPossibleStates()) {
                try {
                    map.color(state.toString(),
                            state.getMapColor(net.minecraft.world.level.EmptyBlockGetter.INSTANCE, net.minecraft.core.BlockPos.ZERO).col);
                } catch (Throwable skipped) {
                }
            }
        }
        map.game(net.neoforged.fml.ModList.get().getModContainerById("minecraft")
                .map(one -> one.getModInfo().getVersion().toString()).orElse(""));
        map.start();
        return map;
    }

    private void dumpCommands(MinecraftServer server, Path folder) {
        try {
            CommandDump.write(
                    folder,
                    "nodes",
                    CommandTree.read(
                            server.getCommands().getDispatcher(),
                            server.createCommandSourceStack()),
                    (message, error) -> LOGGER.warn(message, error));
        } catch (Throwable trouble) {
            LOGGER.warn("Couldn't read the command list", trouble);
        }
    }

    @SubscribeEvent
    public void onStopping(ServerStoppingEvent event) {
        if (parts != null) {
            parts.stop();
            parts = null;
        }
        if (feed != null) {
            feed.stop();
            feed = null;
            watch = null;
        }
        if (map != null) {
            map.stop();
            map = null;
            liveChunks = null;
        }
        if (log == null) {
            return;
        }
        if (flusher != null) {
            flusher.shutdownNow();
            flusher = null;
        }
        log.setLive(new Json()
                .put("at", System.currentTimeMillis())
                .raw("players", "[]")
                .end());
        log.flush();
        log = null;
    }

    @SubscribeEvent
    public void onTickStart(ServerTickEvent.Pre event) {
        JvmStats.tickStart();
    }

    @SubscribeEvent
    public void onTick(ServerTickEvent.Post event) {
        JvmStats.tickEnd();
        if (parts != null) {
            parts.tick();
        }
        look(event.getServer());
    }

    private void look(MinecraftServer server) {
        if (watch != null && !watchBroken) {
            try {
                watch.tick(server);
            } catch (Throwable trouble) {
                watchBroken = true;
                LOGGER.warn("Couldn't read players and entities for the live view; skipping them.", trouble);
            }
        }
        if (log == null) {
            return;
        }
        ticks++;
        if (map != null && liveChunks != null) {
            map.live().tick(liveChunks);
        }
        if (ticks % LIVE_TICKS == 0) {
            snapshot(server);
        }
        if (ticks % PERF_TICKS == 0) {
            logPerf(server);
        }
    }

    private void logPerf(MinecraftServer server) {
        if (!AddonConfig.on("performance-log")) {
            return;
        }
        Runtime runtime = Runtime.getRuntime();
        long usedMib = (runtime.totalMemory() - runtime.freeMemory()) / (1024 * 1024);
        double mspt = server.getAverageTickTimeNanos() / 1_000_000.0;
        double tps = mspt <= 0 ? 20.0 : Math.min(20.0, 1000.0 / mspt);
        log.add(new Json()
                .put("at", System.currentTimeMillis())
                .put("kind", "perf")
                .put("tps", Math.round(tps * 100.0) / 100.0)
                .put("mspt", Math.round(mspt * 100.0) / 100.0)
                .put("memoryMib", usedMib)
                .put("players", server.getPlayerList().getPlayers().size())
                .put("chunks", loadedChunks(server))
                .put("entities", tallyEntities(server).total())
                .end());
    }

    private static long loadedChunks(MinecraftServer server) {
        long chunks = 0;
        for (ServerLevel level : server.getAllLevels()) {
            chunks += level.getChunkSource().getLoadedChunksCount();
        }
        return chunks;
    }

    private static EntityTally tallyEntities(MinecraftServer server) {
        EntityTally tally = new EntityTally();
        for (ServerLevel level : server.getAllLevels()) {
            String world = worldName(server, Bridge.dimensionId(level));
            long before = tally.total();
            for (Entity entity : level.getAllEntities()) {
                tally.add(
                        world,
                        typeId(entity),
                        ((int) Math.floor(entity.getX())) >> 4,
                        ((int) Math.floor(entity.getZ())) >> 4);
            }
            tally.world(world, level.getChunkSource().getLoadedChunksCount(), tally.total() - before);
        }
        return tally;
    }

private static String itemId(net.minecraft.world.item.ItemStack stack) {
        Object key = net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(stack.getItem());
        return key == null ? null : key.toString();
    }

    private static String inventories(MinecraftServer server) {
        Inventories all = new Inventories();
        for (ServerPlayer player : server.getPlayerList().getPlayers()) {
            all.player(player.getScoreboardName(), player.getUUID().toString());
            var bag = player.getInventory();
            for (int at = 0; at < bag.getContainerSize(); at++) {
                var stack = bag.getItem(at);
                if (!stack.isEmpty()) {
                    all.bag(at, itemId(stack), stack.getCount(), stack.getDamageValue());
                }
            }
            var ender = player.getEnderChestInventory();
            for (int at = 0; at < ender.getContainerSize(); at++) {
                var stack = ender.getItem(at);
                if (!stack.isEmpty()) {
                    all.ender(at, itemId(stack), stack.getCount(), stack.getDamageValue());
                }
            }
        }
        return all.json();
    }

    private static String typeId(Entity entity) {
        Object key = net.minecraft.core.registries.BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType());
        return key == null ? null : key.toString();
    }

    private void snapshot(MinecraftServer server) {
        Runtime runtime = Runtime.getRuntime();
        long usedMib = (runtime.totalMemory() - runtime.freeMemory()) / (1024 * 1024);
        long maxMib = runtime.maxMemory() / (1024 * 1024);

        EntityTally tally = tallyEntities(server);
        if (chunks.due()) {
            java.util.Map<String, ServerLevel> byName = new java.util.HashMap<>();
            for (ServerLevel level : server.getAllLevels()) {
                byName.put(worldName(server, Bridge.dimensionId(level)), level);
            }
            log.setLoaded(chunks.json(name -> byName.containsKey(name) ? forcedOf(byName.get(name)) : null));
            if (!inventoriesBroken && AddonConfig.on("inventories")) {
                try {
                    log.setInventories(inventories(server));
                } catch (Throwable trouble) {
                    inventoriesBroken = true;
                    LOGGER.warn("Couldn't read player inventories; skipping them.", trouble);
                }
            }
        }

        StringBuilder people = new StringBuilder("[");
        boolean head = true;
        for (ServerPlayer player : server.getPlayerList().getPlayers()) {
            if (!head) {
                people.append(',');
            }
            head = false;
            people.append(new Json()
                    .put("name", player.getScoreboardName())
                    .put("world", worldName(server, Bridge.dimensionId(Bridge.levelOf(player))))
                    .put("x", player.getX())
                    .put("y", player.getY())
                    .put("z", player.getZ())
                    .put("health", Math.round(player.getHealth()))
                    .put("food", player.getFoodData().getFoodLevel())
                    .put("ping", player.connection.latency())
                    .end());
        }
        people.append(']');
        if (parts != null) {
            log.setNet(parts.net());
        }

        double mspt = server.getAverageTickTimeNanos() / 1_000_000.0;
        double tps = mspt <= 0 ? 20.0 : Math.min(20.0, 1000.0 / mspt);

        log.setLive(new Json()
                .put("at", System.currentTimeMillis())
                .put("tps", Math.round(tps * 100.0) / 100.0)
                .put("mspt", Math.round(mspt * 100.0) / 100.0)
                .put("memoryMib", usedMib)
                .put("maxMemoryMib", maxMib)
                .put("chunks", loadedChunks(server))
                .put("entities", tally.total())
                .raw("entityKinds", tally.kindsJson())
                .raw("hotspots", tally.hotspotsJson())
                .raw("worlds", tally.worldsJson())
                .raw("players", people.toString())
                .raw("jvm", JvmStats.json())
                .end());
    }

    private void flushQuietly() {
        EventLog current = log;
        if (current == null) {
            return;
        }
        try {
            current.flush();
        } catch (RuntimeException error) {
            LOGGER.warn("Something went wrong while flushing records.", error);
        }
    }

    private static String worldName(MinecraftServer server, String dimension) {
        if (server == null || !dimension.startsWith("minecraft:")) {
            return dimension;
        }
        String level = server.getWorldData().getLevelName();
        return switch (dimension.substring("minecraft:".length())) {
            case "overworld" -> level;
            case "the_nether" -> level + "_nether";
            case "the_end" -> level + "_the_end";
            default -> dimension;
        };
    }
}
