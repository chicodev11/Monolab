package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import net.minecraft.block.BlockState;
import net.minecraft.entity.Entity;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.mob.Monster;
import net.minecraft.entity.passive.PassiveEntity;
import net.minecraft.entity.player.PlayerEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.network.packet.s2c.play.BlockUpdateS2CPacket;
import net.minecraft.network.packet.s2c.play.ChunkDeltaUpdateS2CPacket;
import net.minecraft.registry.Registries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

final class YarnWatch {
    private record Used(ServerPlayerEntity player, ServerWorld world, BlockPos at, BlockState before) {}

    private final LiveFeed feed;
    private final List<Used> used = new ArrayList<>();
    private final BlockEars ears;
    private int ticks;

    YarnWatch(LiveFeed feed) {
        this.feed = feed;
        this.ears = new BlockEars(feed, YarnWatch::read);
    }

    static String dimension(ServerWorld world) {
        return world.getRegistryKey().getValue().toString();
    }

    void tick(MinecraftServer server) {
        settle();
        if (++ticks % LiveFeed.TICKS != 0) {
            return;
        }
        feed.check();
        tendEars(server);
        if (feed.on()) {
            feed.publish(snapshot(server));
        }
    }

    private void tendEars(MinecraftServer server) {
        Set<UUID> here = new HashSet<>();
        if (feed.on()) {
            for (ServerWorld level : server.getWorlds()) {
                String world = dimension(level);
                for (ServerPlayerEntity player : level.getPlayers()) {
                    here.add(player.getUuid());
                    ears.tend(player.getUuid(), world, () -> player.networkHandler);
                }
            }
        }
        ears.keep(here);
    }

    private static void read(Object packet, BlockEars.Spot spot) {
        if (packet instanceof BlockUpdateS2CPacket one) {
            spot.at(one.getPos().getX(), one.getPos().getY(), one.getPos().getZ(), one.getState());
        } else if (packet instanceof ChunkDeltaUpdateS2CPacket many) {
            many.visitUpdates((at, state) -> spot.at(at.getX(), at.getY(), at.getZ(), state));
        }
    }

    void broke(ServerPlayerEntity player, ServerWorld world, BlockPos at) {
        if (feed.on()) {
            feed.block(Bridge.nameOf(player), dimension(world), at.getX(), at.getY(), at.getZ(), false, null);
        }
    }

    void used(ServerPlayerEntity player, ServerWorld world, BlockPos at, Direction side) {
        if (feed.on()) {
            for (BlockPos one : List.of(at.toImmutable(), at.offset(side))) {
                used.add(new Used(player, world, one, world.getBlockState(one)));
            }
        }
    }

    private void settle() {
        for (Used one : used) {
            BlockState now = one.world().getBlockState(one.at());
            BlockPos at = one.at();
            if (now.getBlock() != one.before().getBlock() && !now.isAir()) {
                feed.block(Bridge.nameOf(one.player()), dimension(one.world()), at.getX(), at.getY(), at.getZ(), true, now.toString());
            }
        }
        used.clear();
    }

    private WatchLine.Frame snapshot(MinecraftServer server) {
        LiveFeed.Sheet sheet = feed.sheet();
        for (ServerWorld level : server.getWorlds()) {
            String world = dimension(level);
            sheet.world(world, level.getTimeOfDay(), level.isRaining());
            for (ServerPlayerEntity player : level.getPlayers()) {
                feed.swingAt(player.getUuid(), player.handSwinging ? Math.max(0, player.handSwingTicks) : -1);
                sheet.player(
                        Bridge.nameOf(player),
                        player.getUuid(),
                        world,
                        player.getX(),
                        player.getY(),
                        player.getZ(),
                        player.getYaw(),
                        player.getPitch(),
                        player.bodyYaw,
                        player.isSneaking(),
                        itemId(player.getMainHandStack()),
                        !player.isAlive());
            }
        }
        for (ServerWorld level : server.getWorlds()) {
            String world = dimension(level);
            for (ServerPlayerEntity player : level.getPlayers()) {
                if (sheet.full()) {
                    return sheet.end();
                }
                near(sheet, level, world, player);
            }
        }
        return sheet.end();
    }

    private void near(LiveFeed.Sheet sheet, ServerWorld level, String world, ServerPlayerEntity player) {
        for (Entity one : level.getOtherEntities(player, player.getBoundingBox().expand(LiveFeed.REACH, LiveFeed.REACH / 2, LiveFeed.REACH))) {
            if (sheet.full()) {
                return;
            }
            if (one instanceof PlayerEntity || !sheet.fresh(one.getId())) {
                continue;
            }
            sheet.thing(
                    one.getId(),
                    one.getUuid(),
                    Registries.ENTITY_TYPE.getId(one.getType()).toString(),
                    world,
                    one.getX(),
                    one.getY(),
                    one.getZ(),
                    one.getYaw(),
                    one.getWidth(),
                    one.getHeight(),
                    one instanceof Monster ? "h" : one instanceof PassiveEntity ? "p" : one instanceof ItemEntity ? "i" : "o",
                    one instanceof ItemEntity item ? itemId(item.getStack()) : null,
                    one.getCustomName() == null ? null : one.getCustomName().getString(),
                    !one.isAlive());
        }
    }

    private static String itemId(ItemStack stack) {
        return stack.isEmpty() ? null : Registries.ITEM.getId(stack.getItem()).toString();
    }
}
