package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.List;
import net.minecraft.block.BlockState;
import net.minecraft.entity.Entity;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.mob.Monster;
import net.minecraft.entity.passive.PassiveEntity;
import net.minecraft.entity.player.PlayerEntity;
import net.minecraft.item.ItemStack;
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
    private int ticks;

    YarnWatch(LiveFeed feed) {
        this.feed = feed;
    }

    private static String dimension(ServerWorld world) {
        return world.getRegistryKey().getValue().toString();
    }

    void tick(MinecraftServer server) {
        settle();
        if (++ticks % LiveFeed.TICKS != 0) {
            return;
        }
        feed.check();
        if (feed.on()) {
            feed.writeSoon(snapshot(server));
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

    private String snapshot(MinecraftServer server) {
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
                        itemId(player.getMainHandStack()));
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
                    one.getCustomName() == null ? null : one.getCustomName().getString());
        }
    }

    private static String itemId(ItemStack stack) {
        return stack.isEmpty() ? null : Registries.ITEM.getId(stack.getItem()).toString();
    }
}
