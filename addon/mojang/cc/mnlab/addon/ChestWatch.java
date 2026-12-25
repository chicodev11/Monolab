package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Container;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;

final class ChestWatch {
    private static final class Pile {
        private final ItemStack kind;
        private int taken;

        private Pile(ItemStack kind) {
            this.kind = kind;
        }
    }

    private record Visit(ServerPlayer player, ServerLevel level, BlockPos at, String box, AbstractContainerMenu menu, List<Pile> moved) {}

    private final BlockBook book;
    private final Map<UUID, Visit> visits = new HashMap<>();

    ChestWatch(BlockBook book) {
        this.book = book;
    }

    void opened(ServerPlayer player, ServerLevel level, BlockPos at) {
        if (BlockBook.on() && level.getBlockEntity(at) instanceof Container) {
            finish(player.getUUID());
            visits.put(player.getUUID(), new Visit(player, level, at.immutable(),
                    BuiltInRegistries.BLOCK.getKey(level.getBlockState(at).getBlock()).toString(), player.containerMenu, new ArrayList<>()));
        }
    }

    void click(ServerPlayer player, Runnable run) {
        Visit visit = visits.get(player.getUUID());
        if (visit == null || visit.menu() != player.containerMenu) {
            run.run();
            return;
        }
        count(visit, 1);
        try {
            run.run();
        } finally {
            count(visit, -1);
        }
    }

    private static void count(Visit visit, int sign) {
        for (Slot slot : visit.menu().slots) {
            ItemStack stack = slot.getItem();
            if (slot.container == visit.player().getInventory() || stack.isEmpty()) {
                continue;
            }
            Pile pile = visit.moved().stream().filter(one -> ItemStack.isSameItemSameComponents(one.kind, stack)).findFirst().orElse(null);
            if (pile == null) {
                pile = new Pile(stack.copyWithCount(1));
                visit.moved().add(pile);
            }
            pile.taken += sign * stack.getCount();
        }
    }

    void tick(MinecraftServer server) {
        for (Visit one : List.copyOf(visits.values())) {
            if (one.player().containerMenu != one.menu() || server.getPlayerList().getPlayer(one.player().getUUID()) != one.player()) {
                finish(one.player().getUUID());
            }
        }
    }

    void stop() {
        List.copyOf(visits.keySet()).forEach(this::finish);
    }

    private void finish(UUID id) {
        Visit visit = visits.remove(id);
        if (visit == null) {
            return;
        }
        for (Pile pile : visit.moved()) {
            byte[] stack = pile.taken == 0 ? null : MojangLand.pack(visit.level(), pile.kind);
            if (stack != null) {
                BlockPos at = visit.at();
                book.item(new HistoryStore.ItemRow(System.currentTimeMillis(), new HistoryStore.Who(visit.player().getScoreboardName(), id.toString()),
                        Bridge.dimensionId(visit.level()), at.getX(), at.getY(), at.getZ(), pile.taken > 0, Math.abs(pile.taken),
                        BuiltInRegistries.ITEM.getKey(pile.kind.getItem()).toString(), visit.box(), stack));
            }
        }
    }
}
