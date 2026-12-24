package cc.mnlab.addon;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.ToIntFunction;
import java.util.function.ToLongFunction;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.protocol.game.ClientboundBlockUpdatePacket;
import net.minecraft.network.protocol.game.ClientboundSectionBlocksUpdatePacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.AgeableMob;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.state.BlockState;

final class MojangWatch {
    private record Used(ServerPlayer player, ServerLevel level, BlockPos at, BlockState before) {}

    private final LiveFeed feed;
    private final Function<ServerLevel, String> dimensionOf;
    private final ToLongFunction<ServerLevel> timeOf;
    private final List<Used> used = new ArrayList<>();
    private final ToIntFunction<ServerPlayer> swing = swingOf();
    private final BlockEars ears;
    private int ticks;

    MojangWatch(LiveFeed feed, Function<ServerLevel, String> dimensionOf, ToLongFunction<ServerLevel> timeOf) {
        this.feed = feed;
        this.dimensionOf = dimensionOf;
        this.timeOf = timeOf;
        this.ears = new BlockEars(feed, MojangWatch::read);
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
            for (ServerLevel level : server.getAllLevels()) {
                String world = dimensionOf.apply(level);
                for (ServerPlayer player : level.players()) {
                    here.add(player.getUUID());
                    ears.tend(player.getUUID(), world, () -> player.connection);
                }
            }
        }
        ears.keep(here);
    }

    private static void read(Object packet, BlockEars.Spot spot) {
        if (packet instanceof ClientboundBlockUpdatePacket one) {
            spot.at(one.getPos().getX(), one.getPos().getY(), one.getPos().getZ(), one.getBlockState());
        } else if (packet instanceof ClientboundSectionBlocksUpdatePacket many) {
            many.runUpdates((at, state) -> spot.at(at.getX(), at.getY(), at.getZ(), state));
        }
    }

    void broke(ServerPlayer player, ServerLevel level, BlockPos at) {
        if (feed.on()) {
            feed.block(player.getScoreboardName(), dimensionOf.apply(level), at.getX(), at.getY(), at.getZ(), false, null);
        }
    }

    void placed(ServerPlayer player, ServerLevel level, BlockPos at, BlockState now) {
        if (feed.on()) {
            feed.block(player.getScoreboardName(), dimensionOf.apply(level), at.getX(), at.getY(), at.getZ(), true, now.toString());
        }
    }

    void used(ServerPlayer player, ServerLevel level, BlockPos at, Direction side) {
        if (feed.on()) {
            for (BlockPos one : List.of(at.immutable(), at.relative(side))) {
                used.add(new Used(player, level, one, level.getBlockState(one)));
            }
        }
    }

    private void settle() {
        for (Used one : used) {
            BlockState now = one.level().getBlockState(one.at());
            if (now.getBlock() != one.before().getBlock() && !now.isAir()) {
                placed(one.player(), one.level(), one.at(), now);
            }
        }
        used.clear();
    }

    private WatchLine.Frame snapshot(MinecraftServer server) {
        LiveFeed.Sheet sheet = feed.sheet();
        for (ServerLevel level : server.getAllLevels()) {
            String world = dimensionOf.apply(level);
            sheet.world(world, timeOf.applyAsLong(level), level.isRaining());
            for (ServerPlayer player : level.players()) {
                feed.swingAt(player.getUUID(), swing.applyAsInt(player));
                sheet.player(
                        player.getScoreboardName(),
                        player.getUUID(),
                        world,
                        player.getX(),
                        player.getY(),
                        player.getZ(),
                        player.getYRot(),
                        player.getXRot(),
                        player.yBodyRot,
                        player.isShiftKeyDown(),
                        itemId(player.getMainHandItem()),
                        !player.isAlive());
            }
        }
        for (ServerLevel level : server.getAllLevels()) {
            String world = dimensionOf.apply(level);
            for (ServerPlayer player : level.players()) {
                if (sheet.full()) {
                    return sheet.end();
                }
                near(sheet, level, world, player);
            }
        }
        return sheet.end();
    }

    private void near(LiveFeed.Sheet sheet, ServerLevel level, String world, ServerPlayer player) {
        for (Entity one : level.getEntities(player, player.getBoundingBox().inflate(LiveFeed.REACH, LiveFeed.REACH / 2, LiveFeed.REACH))) {
            if (sheet.full()) {
                return;
            }
            if (one instanceof Player || !sheet.fresh(one.getId())) {
                continue;
            }
            sheet.thing(
                    one.getId(),
                    one.getUUID(),
                    BuiltInRegistries.ENTITY_TYPE.getKey(one.getType()).toString(),
                    world,
                    one.getX(),
                    one.getY(),
                    one.getZ(),
                    one.getYRot(),
                    one.getBbWidth(),
                    one.getBbHeight(),
                    one instanceof Enemy ? "h" : one instanceof AgeableMob ? "p" : one instanceof ItemEntity ? "i" : "o",
                    one instanceof ItemEntity item ? itemId(item.getItem()) : null,
                    one.getCustomName() == null ? null : one.getCustomName().getString(),
                    !one.isAlive());
        }
    }

    private static ToIntFunction<ServerPlayer> swingOf() {
        try {
            Field moving = LivingEntity.class.getField("swinging");
            Field time = LivingEntity.class.getField("swingTime");
            return player -> {
                try {
                    return moving.getBoolean(player) ? Math.max(0, time.getInt(player)) : -1;
                } catch (IllegalAccessException hidden) {
                    return -1;
                }
            };
        } catch (NoSuchFieldException newer) {
            return swingMethods();
        }
    }

    private static ToIntFunction<ServerPlayer> swingMethods() {
        try {
            Method moving = LivingEntity.class.getMethod("isSwinging");
            Method amount = LivingEntity.class.getMethod("getSwingAnimation", float.class);
            return player -> {
                try {
                    return (boolean) moving.invoke(player) ? Math.round((float) amount.invoke(player, 1f) * 1000) : -1;
                } catch (ReflectiveOperationException hidden) {
                    return -1;
                }
            };
        } catch (NoSuchMethodException unknown) {
            return player -> -1;
        }
    }

    private static String itemId(ItemStack stack) {
        return stack.isEmpty() ? null : BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
    }
}
