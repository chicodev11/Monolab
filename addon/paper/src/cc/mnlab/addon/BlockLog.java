package cc.mnlab.addon;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Bukkit;
import org.bukkit.ExplosionResult;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.type.Bed;
import org.bukkit.block.data.type.Stairs;
import org.bukkit.block.data.type.TrapDoor;
import org.bukkit.entity.Enderman;
import org.bukkit.entity.Player;
import org.bukkit.entity.Ravager;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.entity.Wither;
import org.bukkit.entity.Zombie;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.plugin.Plugin;

final class BlockLog implements Listener {
    private static final long TRACE_MS = 400;
    private static final long SAME_MS = 60;
    private static final BlockFace[] SIDES = {BlockFace.UP, BlockFace.DOWN, BlockFace.NORTH, BlockFace.SOUTH, BlockFace.EAST, BlockFace.WEST};

    private final Plugin plugin;
    private final BlockBook book;
    private final Map<Spot, Trace> traces = new ConcurrentHashMap<>();

    BlockLog(Plugin plugin, BlockBook book) {
        this.plugin = plugin;
        this.book = book;
    }

    void sample(Collection<? extends Player> players) {
        List<BlockBook.Foot> people = new ArrayList<>();
        for (Player player : players) {
            Location spot = player.getLocation();
            if (spot.getWorld() != null) {
                people.add(new BlockBook.Foot(player.getName(), player.getUniqueId(), spot.getWorld().getKey().toString(),
                        spot.getX(), spot.getY(), spot.getZ(), spot.getYaw()));
            }
        }
        book.sample(people);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent event) {
        Block block = event.getBlock();
        Actor who = Actor.of(event.getPlayer());
        gone(who, block, "break");
        Block half = otherHalf(block);
        if (half != null) {
            gone(who, half, "break");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent event) {
        Block block = event.getBlockPlaced();
        Actor who = Actor.of(event.getPlayer());
        if (event instanceof BlockMultiPlaceEvent many) {
            for (BlockState was : many.getReplacedBlockStates()) {
                add(who, was.getBlock(), "place", was.getBlockData().getAsString(), was.getBlock().getBlockData().getAsString(), null);
            }
            return;
        }
        add(who, block, "place", event.getBlockReplacedState().getBlockData().getAsString(), block.getBlockData().getAsString(), null);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onLoose(BlockDestroyEvent event) {
        Block block = event.getBlock();
        Actor who = near(block);
        if (who != null) {
            gone(who, block, "break");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onExplode(EntityExplodeEvent event) {
        if (breaks(event.getExplosionResult())) {
            Actor who = event.getEntity() instanceof TNTPrimed tnt && tnt.getSource() instanceof Player player
                    ? Actor.of(player)
                    : Actor.of(event.getEntityType().getKey().getKey());
            event.blockList().forEach(one -> gone(who, one, "explode"));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBlast(BlockExplodeEvent event) {
        if (breaks(event.getExplosionResult())) {
            Actor who = Actor.of(event.getExplodedBlockState().getType().getKey().getKey());
            event.blockList().forEach(one -> gone(who, one, "explode"));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBurn(BlockBurnEvent event) {
        gone(Actor.of("fire"), event.getBlock(), "burn");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onMob(EntityChangeBlockEvent event) {
        if (event.getEntity() instanceof Enderman || event.getEntity() instanceof Wither
                || event.getEntity() instanceof Ravager || event.getEntity() instanceof Zombie) {
            Block block = event.getBlock();
            add(Actor.of(event.getEntityType().getKey().getKey()), block, "change",
                    block.getBlockData().getAsString(), event.getBlockData().getAsString(), BlockKeep.save(block));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onEmpty(PlayerBucketEmptyEvent event) {
        bucket(event, "place");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onFill(PlayerBucketFillEvent event) {
        bucket(event, "break");
    }

    private void bucket(PlayerBucketEvent event, String action) {
        if (!BlockBook.on()) {
            return;
        }
        Block block = event.getBlock();
        Actor who = Actor.of(event.getPlayer());
        String from = block.getBlockData().getAsString();
        Bukkit.getRegionScheduler().run(plugin, block.getLocation(), task -> {
            String to = block.getBlockData().getAsString();
            if (!from.equals(to)) {
                add(who, block, action, from, to, null);
            }
        });
    }

    private static boolean breaks(ExplosionResult result) {
        return result == ExplosionResult.DESTROY || result == ExplosionResult.DESTROY_WITH_DECAY;
    }

    private static Block otherHalf(Block block) {
        BlockData data = block.getBlockData();
        Block other = null;
        if (data instanceof Bed bed) {
            other = block.getRelative(bed.getPart() == Bed.Part.HEAD ? bed.getFacing().getOppositeFace() : bed.getFacing());
        } else if (data instanceof Bisected tall && !(data instanceof Stairs) && !(data instanceof TrapDoor)) {
            other = block.getRelative(tall.getHalf() == Bisected.Half.TOP ? BlockFace.DOWN : BlockFace.UP);
        }
        return other != null && other.getType() == block.getType() ? other : null;
    }

    private Actor near(Block block) {
        long now = System.currentTimeMillis();
        for (BlockFace face : SIDES) {
            Trace trace = traces.get(Spot.of(block.getRelative(face)));
            if (trace != null && now - trace.at() < TRACE_MS) {
                return trace.who();
            }
        }
        return null;
    }

    private void gone(Actor who, Block block, String action) {
        if (block.getType().isAir() || !BlockBook.on()) {
            return;
        }
        Trace trace = traces.get(Spot.of(block));
        if (trace != null && trace.gone() && System.currentTimeMillis() - trace.at() < SAME_MS) {
            return;
        }
        add(who, block, action, block.getBlockData().getAsString(), "minecraft:air", BlockKeep.save(block));
    }

    private void add(Actor who, Block block, String action, String from, String to, byte[] nbt) {
        if (book.add(who.who(), block.getWorld().getKey().toString(), block.getX(), block.getY(), block.getZ(), action, from, to, nbt)) {
            traces.put(Spot.of(block), new Trace(who, System.currentTimeMillis(), to.equals("minecraft:air")));
        }
    }

    private record Actor(HistoryStore.Who who) {
        static Actor of(Player player) {
            return new Actor(new HistoryStore.Who(player.getName(), player.getUniqueId().toString()));
        }

        static Actor of(String cause) {
            return new Actor(new HistoryStore.Who("#" + cause, ""));
        }
    }

    private record Spot(java.util.UUID world, int x, int y, int z) {
        static Spot of(Block block) {
            return new Spot(block.getWorld().getUID(), block.getX(), block.getY(), block.getZ());
        }
    }

    private record Trace(Actor who, long at, boolean gone) {}

    void flush() {
        long old = System.currentTimeMillis() - TRACE_MS;
        traces.values().removeIf(one -> one.at() < old);
        book.flush();
    }
}
