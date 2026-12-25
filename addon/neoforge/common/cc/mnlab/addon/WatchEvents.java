package cc.mnlab.addon;

import java.util.function.Consumer;
import java.util.function.Supplier;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.level.block.state.BlockState;
import net.neoforged.bus.api.Event;
import net.neoforged.bus.api.EventPriority;
import net.neoforged.neoforge.common.NeoForge;

final class WatchEvents {
    private WatchEvents() {}

    static void listen(Supplier<LiveFeed> feed, Supplier<MojangWatch> watch, Supplier<ModParts> parts) {
        on("net.neoforged.neoforge.event.ServerChatEvent", event -> {
            LiveFeed now = feed.get();
            if (read(event, "getPlayer") instanceof ServerPlayer player && read(event, "getRawText") instanceof String text) {
                if (now != null && now.on()) {
                    now.chat(player.getScoreboardName(), text);
                }
                if (parts.get() != null) {
                    parts.get().said(player.getScoreboardName(), text);
                }
            }
        });
        Consumer<Event> broke = event -> {
            MojangWatch now = watch.get();
            if (now != null && read(event, "getPlayer") instanceof ServerPlayer player
                    && read(event, "getLevel") instanceof ServerLevel level
                    && read(event, "getPos") instanceof BlockPos at) {
                now.broke(player, level, at);
            }
        };
        if (!on("net.neoforged.neoforge.event.level.BlockEvent$BreakEvent", broke)) {
            on("net.neoforged.neoforge.event.level.block.BreakBlockEvent", broke);
        }
        on("net.neoforged.neoforge.event.level.BlockEvent$EntityPlaceEvent", event -> {
            MojangWatch now = watch.get();
            if (now != null && read(event, "getEntity") instanceof ServerPlayer player
                    && read(event, "getLevel") instanceof ServerLevel level
                    && read(event, "getPos") instanceof BlockPos at
                    && read(event, "getPlacedBlock") instanceof BlockState state) {
                now.placed(player, level, at, state);
            }
        });
    }

    private static boolean on(String name, Consumer<Event> then) {
        try {
            Class<? extends Event> type = Class.forName(name).asSubclass(Event.class);
            add(type, then);
            return true;
        } catch (ClassNotFoundException | ClassCastException | IllegalArgumentException missing) {
            return false;
        }
    }

    private static <T extends Event> void add(Class<T> type, Consumer<Event> then) {
        NeoForge.EVENT_BUS.addListener(EventPriority.LOWEST, false, type, then::accept);
    }

    private static Object read(Event event, String method) {
        try {
            return event.getClass().getMethod(method).invoke(event);
        } catch (ReflectiveOperationException missing) {
            return null;
        }
    }
}
