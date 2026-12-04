package com.github.chicodev11.monolab.addon;

import io.papermc.paper.event.player.PlayerPickBlockEvent;
import io.papermc.paper.event.player.PlayerPickEntityEvent;
import java.util.function.Predicate;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;

final class StudioPicks implements Listener {
    record Pick(ItemStack item, Predicate<ItemStack> same) {}

    private final StudioBlocks blocks;
    private final StudioFurniture furniture;

    StudioPicks(StudioBlocks blocks, StudioFurniture furniture) {
        this.blocks = blocks;
        this.furniture = furniture;
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onPickBlock(PlayerPickBlockEvent event) {
        Pick pick = blocks.pick(event.getBlock());
        if (pick == null) {
            pick = furniture.pick(event.getBlock());
        }
        if (pick != null) {
            event.setCancelled(true);
            give(event.getPlayer(), pick);
        }
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onPickEntity(PlayerPickEntityEvent event) {
        Pick pick = furniture.pick(event.getEntity());
        if (pick != null) {
            event.setCancelled(true);
            give(event.getPlayer(), pick);
        }
    }

    static void give(Player player, Pick pick) {
        PlayerInventory inventory = player.getInventory();
        int found = -1;
        for (int slot = 0; slot < 36 && found < 0; slot++) {
            ItemStack stack = inventory.getItem(slot);
            if (stack != null && !stack.getType().isAir() && pick.same().test(stack)) {
                found = slot;
            }
        }
        if (found >= 0 && found < 9) {
            inventory.setHeldItemSlot(found);
            return;
        }
        if (found < 0 && player.getGameMode() != GameMode.CREATIVE) {
            return;
        }
        int target = hotbarSlot(inventory);
        ItemStack there = inventory.getItem(target);
        if (found >= 0) {
            inventory.setItem(target, inventory.getItem(found));
            inventory.setItem(found, there);
        } else {
            if (there != null && !there.getType().isAir()) {
                int free = inventory.firstEmpty();
                if (free >= 0 && free < 36) {
                    inventory.setItem(free, there);
                }
            }
            inventory.setItem(target, pick.item());
        }
        inventory.setHeldItemSlot(target);
    }

    private static int hotbarSlot(PlayerInventory inventory) {
        int held = inventory.getHeldItemSlot();
        if (empty(inventory.getItem(held))) {
            return held;
        }
        for (int slot = 0; slot < 9; slot++) {
            if (empty(inventory.getItem(slot))) {
                return slot;
            }
        }
        return held;
    }

    private static boolean empty(ItemStack stack) {
        return stack == null || stack.getType().isAir();
    }
}
