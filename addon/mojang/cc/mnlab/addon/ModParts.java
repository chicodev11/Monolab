package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.BiConsumer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.decoration.ArmorStand;
import net.minecraft.world.entity.item.PrimedTnt;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.block.state.BlockState;

final class ModParts {
    private static final int SAMPLE_TICKS = 10;

    private record Seen(String world, GameType mode) {}

    private final MinecraftServer server;
    private final BiConsumer<String, Throwable> warn;
    private final ScheduledExecutorService worker;
    private final HistoryStore history;
    private final BlockBook book;
    private final SceneBook scene;
    private final PlayerBook people;
    private final ReportBook reports;
    private final RelayPeers peers;
    private final NetMeter net;
    private final ChestWatch chests;
    private final MojangDriver driver;
    private final MojangEyes eyes;
    private final Rollbacks<BlockState> rollbacks;
    private final Map<UUID, Seen> online = new HashMap<>();
    private ModStudio studio;
    private boolean broken;
    private long ticks;
    private Consumer<MinecraftServer> resting;
    private final LiveFeed feed;
    private final PregenDesk pregen;

    ModParts(MinecraftServer server, Path folder, String version, LiveFeed feed, BiConsumer<String, Throwable> warn) {
        this.feed = feed;
        this.server = server;
        this.warn = warn;
        worker = Executors.newSingleThreadScheduledExecutor(work -> {
            Thread thread = new Thread(work, "Monolab-work");
            thread.setDaemon(true);
            return thread;
        });
        history = new HistoryStore(folder, new SqliteJar(folder), warn);
        book = new BlockBook(history, folder, warn);
        scene = new SceneBook(folder, warn);
        people = new PlayerBook(folder, warn);
        reports = new ReportBook(folder, this::apart, warn);
        peers = new RelayPeers(folder);
        net = new NetMeter(server::getConnection, peers, warn);
        chests = new ChestWatch(book);
        driver = new MojangDriver(server);
        eyes = new MojangEyes(feed, driver);
        feed.driver(driver::hear);
        feed.ground(new FreshChunks(new MojangFresh(server)));
        rollbacks = new Rollbacks<>(new MojangLand.Lands(server, this::apart, work -> every(work, 250)), folder, history, book, warn);
        rollbacks.shows(feed::changed);
        if (history.open()) {
            every(() -> {
                book.flush();
                scene.flush();
            }, 1_000);
            rollbacks.start();
        }
        every(people::flush, 60_000);
        try {
            studio = new ModStudio(server, folder, version, warn);
            every(studio::poll, 2_000);
            every(studio::tests, 500);
            every(studio::save, 30_000);
        } catch (RuntimeException | LinkageError trouble) {
            studio = null;
            warn.accept("Couldn't start the studio.", trouble);
        }
        var log = org.slf4j.LoggerFactory.getLogger("Monolab");
        pregen = new PregenDesk(new MojangPregen(server), folder, log::info, warn);
        Causes.start(this);
    }

    static ModParts start(MinecraftServer server, Path folder, String version, LiveFeed feed, BiConsumer<String, Throwable> warn) {
        try {
            return new ModParts(server, folder, version, feed, warn);
        } catch (RuntimeException | LinkageError trouble) {
            warn.accept("Couldn't start the block log and player records.", trouble);
            return null;
        }
    }

    MinecraftServer server() {
        return server;
    }

    BlockBook book() {
        return book;
    }

    SceneBook scene() {
        return scene;
    }

    PlayerBook people() {
        return people;
    }

    String net() {
        List<NetMeter.Who> all = new ArrayList<>();
        for (ServerPlayer player : server.getPlayerList().getPlayers()) {
            all.add(new NetMeter.Who(player.getScoreboardName(), player.connection, player.connection.latency()));
        }
        return net.second(all);
    }

    RelayPeers peers() {
        return peers;
    }

    ChestWatch chests() {
        return chests;
    }

    MojangDriver driver() {
        return driver;
    }

    MojangEyes eyes() {
        return eyes;
    }

    ModStudio studio() {
        return studio;
    }

    ReportBook reports() {
        return reports;
    }

    private void apart(Runnable work) {
        try {
            worker.execute(() -> quietly(work));
        } catch (RejectedExecutionException stopped) {
            return;
        }
    }

    private void every(Runnable work, long gap) {
        worker.scheduleWithFixedDelay(() -> quietly(work), gap, gap, TimeUnit.MILLISECONDS);
    }

    private void quietly(Runnable work) {
        try {
            work.run();
        } catch (RuntimeException trouble) {
            warn.accept("Something went wrong while keeping records.", trouble);
        }
    }

    static String worldName(ServerLevel level) {
        String dimension = Bridge.dimensionId(level);
        String name = level.getServer().getWorldData().getLevelName();
        return switch (dimension) {
            case "minecraft:overworld" -> name;
            case "minecraft:the_nether" -> name + "_nether";
            case "minecraft:the_end" -> name + "_the_end";
            default -> dimension;
        };
    }

    PregenDesk pregen() {
        return pregen;
    }

    LiveFeed feed() {
        return feed;
    }

    void whenResting(Consumer<MinecraftServer> next) {
        resting = next;
    }

    void rest(MinecraftServer server) {
        if (resting != null) {
            resting.accept(server);
        }
    }

    void tick() {
        ticks++;
        driver.tick();
        eyes.tick(server);
        if (studio != null) {
            studio.tick();
        }
        if (broken) {
            return;
        }
        try {
            chests.tick(server);
            follow();
            if (ticks % SAMPLE_TICKS == 0) {
                sample();
            }
        } catch (RuntimeException | LinkageError trouble) {
            broken = true;
            warn.accept("Couldn't keep player records; skipping them.", trouble);
        }
    }

    private void follow() {
        Set<UUID> here = new HashSet<>();
        for (ServerPlayer player : server.getPlayerList().getPlayers()) {
            UUID id = player.getUUID();
            here.add(id);
            Seen now = new Seen(worldName(Bridge.levelOf(player)), player.gameMode.getGameModeForPlayer());
            Seen was = online.put(id, now);
            if (was == null) {
                people.begin(id, player.getScoreboardName(), now.world(), true);
                if (player.getStats().getValue(Stats.CUSTOM.get(Stats.LEAVE_GAME)) == 0) {
                    people.note(id, "first_join", "");
                }
            } else if (!was.equals(now)) {
                if (!was.world().equals(now.world())) {
                    people.note(id, "world", was.world() + " → " + now.world());
                }
                if (was.mode() != now.mode()) {
                    people.note(id, "gamemode", now.mode().getName());
                }
            }
        }
        online.keySet().removeIf(id -> {
            if (here.contains(id)) {
                return false;
            }
            people.quit(id);
            apart(() -> people.close(id));
            return true;
        });
    }

    private void sample() {
        List<ServerPlayer> all = server.getPlayerList().getPlayers();
        List<BlockBook.Foot> feet = new ArrayList<>();
        for (ServerPlayer one : all) {
            feet.add(new BlockBook.Foot(one.getScoreboardName(), one.getUUID(), Bridge.dimensionId(Bridge.levelOf(one)), one.getX(), one.getY(), one.getZ(), one.getYRot()));
        }
        book.sample(feet);
        long now = System.currentTimeMillis();
        if (!scene.begin(now, online.keySet())) {
            return;
        }
        Set<Integer> seen = new HashSet<>();
        for (ServerPlayer player : all) {
            scene.vital(player.getUUID(), player.getScoreboardName(), player.isDeadOrDying() ? 0 : player.getHealth(), player.getMaxHealth(),
                    player.getFoodData().getFoodLevel(), now);
            ServerLevel level = Bridge.levelOf(player);
            for (Entity one : level.getEntities(player, player.getBoundingBox().inflate(SceneBook.REACH))) {
                if (seen.size() >= SceneBook.MOST_MOBS) {
                    break;
                }
                boolean kept = one instanceof LivingEntity && !(one instanceof Player) && !(one instanceof ArmorStand) || one instanceof PrimedTnt;
                if (kept && one.isAlive() && seen.add(one.getId())) {
                    scene.mob(one.getId(), BuiltInRegistries.ENTITY_TYPE.getKey(one.getType()).toString(), Bridge.dimensionId(level),
                            one.getX(), one.getY(), one.getZ(), one.getYRot(), one.getBbHeight(),
                            one.getCustomName() == null ? null : one.getCustomName().getString(), now);
                }
            }
        }
        scene.gone(seen, now);
    }

    void touched(ServerPlayer player, ServerLevel level, BlockPos at, BlockState state, boolean broke) {
        if (broke) {
            scene.broke(player.getUUID(), BuiltInRegistries.BLOCK.getKey(state.getBlock()).getPath());
        }
        eyes.touched(player, level, at, state, broke);
    }

    void said(String player, String text) {
        scene.said(player, text);
        reports.said(player, text);
    }

    void died(ServerPlayer player, String text) {
        scene.hold();
        people.note(player.getUUID(), "death", text);
        if (studio != null) {
            studio.died(player);
        }
    }

    void stop() {
        net.stop();
        pregen.stop();
        Causes.stop();
        if (studio != null) {
            studio.stop();
        }
        driver.stop();
        eyes.stop();
        chests.stop();
        rollbacks.stop();
        worker.shutdown();
        try {
            if (!worker.awaitTermination(5, TimeUnit.SECONDS)) {
                worker.shutdownNow();
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
        people.stop();
        book.flush();
        scene.flush();
        history.close();
    }
}
