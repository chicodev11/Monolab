package cc.mnlab.addon;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.network.protocol.game.ServerboundPlayerActionPacket.Action;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

record MojangHands(ServerPlayer player, DriveOrder order) implements DriveHands.Body<MojangHands.Aim> {
    record Aim(BlockPos at, Direction side) {
        @Override
        public boolean equals(Object other) {
            return other instanceof Aim one && one.at.equals(at);
        }

        @Override
        public int hashCode() {
            return at.hashCode();
        }
    }

    private BlockHitResult ahead() {
        Vec3 eye = player.getEyePosition();
        BlockHitResult found = MojangDriver.look(player, level(), eye, MojangDriver.end(eye, order, MojangDriver.USE_REACH));
        return found.getType() == HitResult.Type.BLOCK ? found : null;
    }

    private ServerLevel level() {
        return Bridge.levelOf(player);
    }

    @Override
    public boolean strike() {
        return MojangDriver.hit(player, order);
    }

    @Override
    public Aim aim() {
        BlockHitResult found = ahead();
        return found == null ? null : new Aim(found.getBlockPos(), found.getDirection());
    }

    @Override
    public void dig(Aim block, DriveHands.Dig stage) {
        Action action = switch (stage) {
            case START -> Action.START_DESTROY_BLOCK;
            case STOP -> Action.ABORT_DESTROY_BLOCK;
            case FINISH -> Action.STOP_DESTROY_BLOCK;
        };
        player.gameMode.handleBlockBreakAction(block.at(), action, block.side(), Bridge.top(level()), 0);
    }

    @Override
    public float crack(Aim block) {
        return level().getBlockState(block.at()).getDestroyProgress(player, level(), block.at());
    }

    @Override
    public boolean gone(Aim block) {
        return level().getBlockState(block.at()).isAir();
    }

    @Override
    public void wave() {
        Bridge.wave(player);
    }

    @Override
    public boolean using() {
        return player.isUsingItem();
    }

    @Override
    public void use() {
        InteractionHand hand = InteractionHand.MAIN_HAND;
        Entity near = MojangDriver.facing(player, order);
        if (near != null && Bridge.touch(player, near, hand)) {
            Bridge.wave(player);
            return;
        }
        BlockHitResult found = ahead();
        ItemStack held = player.getItemInHand(hand);
        if (found != null && player.gameMode.useItemOn(player, level(), held, hand, found).consumesAction()) {
            Bridge.wave(player);
            return;
        }
        held = player.getItemInHand(hand);
        if (!held.isEmpty() && player.gameMode.useItem(player, level(), held, hand).consumesAction() && !player.isUsingItem()) {
            Bridge.wave(player);
        }
    }

    @Override
    public void letGo() {
        player.releaseUsingItem();
    }

    @Override
    public void pose(boolean sneak, boolean sprint) {
        player.setShiftKeyDown(sneak);
        player.setSprinting(sprint);
    }

    @Override
    public void slot(int at) {
        Bridge.pick(player, at);
    }

    @Override
    public void drop(boolean all) {
        player.drop(all);
    }

    @Override
    public void swap() {
        ItemStack off = player.getItemInHand(InteractionHand.OFF_HAND);
        player.setItemInHand(InteractionHand.OFF_HAND, player.getItemInHand(InteractionHand.MAIN_HAND));
        player.setItemInHand(InteractionHand.MAIN_HAND, off);
        player.stopUsingItem();
    }

    @Override
    public void fly() {
        if (player.getAbilities().mayfly) {
            player.getAbilities().flying = !player.getAbilities().flying;
            player.onUpdateAbilities();
        }
    }

    @Override
    public void click(boolean own, int at, int button, boolean shift) {
        AbstractContainerMenu menu = player.containerMenu;
        int slot = own ? mine(menu, player.getInventory(), at) : theirs(menu, player.getInventory(), at, menu == player.inventoryMenu);
        if (slot >= 0) {
            Causes.driven(player, () -> Bridge.click(player, menu, slot, button, shift));
        }
    }

    private static int mine(AbstractContainerMenu menu, Inventory inventory, int at) {
        for (int one = 0; one < menu.slots.size(); one++) {
            Slot slot = menu.slots.get(one);
            if (slot.container == inventory && slot.getContainerSlot() == at) {
                return one;
            }
        }
        return -1;
    }

    private static int theirs(AbstractContainerMenu menu, Inventory inventory, int at, boolean pack) {
        if (pack) {
            return at >= 0 && at < DriveHands.PACK.length ? DriveHands.PACK[at] : -1;
        }
        int seen = 0;
        for (int one = 0; one < menu.slots.size(); one++) {
            if (menu.slots.get(one).container != inventory && seen++ == at) {
                return one;
            }
        }
        return -1;
    }
}
