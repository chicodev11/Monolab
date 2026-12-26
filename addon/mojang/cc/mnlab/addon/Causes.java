package cc.mnlab.addon;

import com.mojang.brigadier.ParseResults;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import java.util.function.Supplier;
import net.minecraft.advancements.AdvancementHolder;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.PlayerChatMessage;
import net.minecraft.network.protocol.game.ServerboundUseItemOnPacket;
import net.minecraft.network.protocol.game.ServerboundUseItemPacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stat;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.MenuProvider;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.item.PrimedTnt;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.BucketItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.BaseFireBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.BlockHitResult;

public final class Causes {
    private enum Kind { BREAK, USE, BLAST, FIRE, MOB }

    private record Cause(Kind kind, HistoryStore.Who who, ServerPlayer player, Item held) {}

    private static volatile ModParts parts;
    private static Cause now;
    private static String entering;

    private Causes() {}

    static void start(ModParts next) {
        now = null;
        parts = next;
    }

    static void stop() {
        parts = null;
        now = null;
    }

    public static boolean idle() {
        return now == null;
    }

    public static boolean awake() {
        ModParts now = parts;
        return now != null && now.pregen().awake();
    }

    public static void resting(MinecraftServer server) {
        ModParts held = here();
        if (held != null) {
            held.rest(server);
        }
    }

    public static void sent(ServerLevel level, BlockPos at, BlockState now) {
        ModParts held = parts;
        if (held != null && held.feed().on()) {
            held.feed().seen(Bridge.dimensionId(level), at.getX(), at.getY(), at.getZ(), now);
        }
    }

    private static ModParts here() {
        ModParts held = parts;
        return held != null && held.server().isSameThread() ? held : null;
    }

    private static <R> R with(Cause cause, Supplier<R> run) {
        Cause outer = now;
        now = cause;
        try {
            return run.get();
        } finally {
            now = outer;
        }
    }

    private static HistoryStore.Who who(ServerPlayer player) {
        return new HistoryStore.Who(player.getScoreboardName(), player.getUUID().toString());
    }

    private static ModStudio studio() {
        ModParts held = here();
        return held == null ? null : held.studio();
    }

    public static boolean breaking(ServerPlayer player, BlockPos at, BooleanSupplier run) {
        ModStudio studio = studio();
        if (studio != null && studio.rules().has("break")
                && studio.rules().fire("break", player, ModRules.at("left", Bridge.levelOf(player).getBlockState(at), at))) {
            return false;
        }
        return here() == null ? run.getAsBoolean() : with(new Cause(Kind.BREAK, who(player), player, null), run::getAsBoolean);
    }

    public static InteractionResult using(ServerPlayer player, ItemStack stack, InteractionHand hand, BlockHitResult hit, Supplier<InteractionResult> run) {
        ModStudio studio = studio();
        if (studio == null) {
            return using(player, stack, hit == null ? null : hit.getBlockPos(), run);
        }
        ServerLevel level = Bridge.levelOf(player);
        BlockPos at = hit == null ? null : hit.getBlockPos().immutable();
        BlockPos next = hit == null ? null : at.relative(hit.getDirection());
        if (hand == InteractionHand.MAIN_HAND && studio.clicked(player, "right", at)) {
            resend(player, hit == null ? new BlockPos[0] : new BlockPos[] {at, next});
            return InteractionResult.FAIL;
        }
        if (at == null || !(stack.getItem() instanceof BlockItem item) || !studio.rules().has("place")) {
            return using(player, stack, at, run);
        }
        BlockState[] were = {level.getBlockState(at), level.getBlockState(next)};
        int count = stack.getCount();
        InteractionResult out = using(player, stack, at, run);
        for (int one = 0; one < 2; one++) {
            BlockPos spot = one == 0 ? at : next;
            BlockState now = level.getBlockState(spot);
            if (now == were[one] || now.getBlock() != item.getBlock()) {
                continue;
            }
            if (studio.rules().fire("place", player, ModRules.at("right", now, spot))) {
                level.setBlock(spot, were[one], 3);
                if (!player.hasInfiniteMaterials()) {
                    stack.setCount(count);
                }
                resend(player, at, next);
                return InteractionResult.FAIL;
            }
            break;
        }
        return out;
    }

    private static void resend(ServerPlayer player, BlockPos... touched) {
        ServerLevel level = Bridge.levelOf(player);
        for (BlockPos one : touched) {
            player.connection.send(new net.minecraft.network.protocol.game.ClientboundBlockUpdatePacket(level, one));
        }
        player.inventoryMenu.sendAllDataToRemote();
    }

    private static <R> R using(ServerPlayer player, ItemStack stack, BlockPos at, Supplier<R> run) {
        ModParts held = here();
        if (held == null) {
            return run.get();
        }
        AbstractContainerMenu before = player.containerMenu;
        BlockPos spot = at == null ? null : at.immutable();
        R out = with(new Cause(Kind.USE, who(player), player, stack.getItem()), run);
        if (spot != null && player.containerMenu != before && player.containerMenu != player.inventoryMenu) {
            held.chests().opened(player, Bridge.levelOf(player), spot);
        }
        return out;
    }

    public static void blast(Level level, Entity direct, Entity source, Runnable run) {
        ModParts held = level instanceof ServerLevel ? here() : null;
        if (held == null) {
            run.run();
            return;
        }
        held.scene().hold();
        HistoryStore.Who who;
        if (direct instanceof PrimedTnt && source instanceof ServerPlayer player) {
            who = who(player);
        } else if (direct != null) {
            who = BlockBook.cause(BuiltInRegistries.ENTITY_TYPE.getKey(direct.getType()).getPath());
        } else {
            who = now != null ? now.who() : BlockBook.cause("explosion");
        }
        with(new Cause(Kind.BLAST, who, null, null), () -> {
            run.run();
            return null;
        });
    }

    public static void burning(Runnable run) {
        if (here() == null) {
            run.run();
            return;
        }
        with(new Cause(Kind.FIRE, BlockBook.cause("fire"), null, null), () -> {
            run.run();
            return null;
        });
    }

    public static void ticking(Entity entity, Runnable run) {
        if (!(entity instanceof Mob) || here() == null) {
            run.run();
            return;
        }
        var id = BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType());
        boolean digs = !id.getNamespace().equals("minecraft") || switch (id.getPath()) {
            case "enderman", "wither", "ravager", "zombie", "husk", "drowned", "zombie_villager", "zombified_piglin" -> true;
            default -> false;
        };
        if (!digs) {
            run.run();
            return;
        }
        with(new Cause(Kind.MOB, BlockBook.cause(id.getPath()), null, null), () -> {
            run.run();
            return null;
        });
    }

    public static boolean set(Level level, BlockPos at, BooleanSupplier run) {
        Cause cause = now;
        ModParts held = cause == null || !(level instanceof ServerLevel) ? null : here();
        if (held == null || !BlockBook.on()) {
            return run.getAsBoolean();
        }
        ServerLevel here = (ServerLevel) level;
        BlockPos spot = at.immutable();
        BlockState from = here.getBlockState(spot);
        byte[] kept = from.hasBlockEntity() ? MojangLand.save(here, spot) : null;
        boolean done = run.getAsBoolean();
        if (done) {
            note(held, cause, here, spot, from, here.getBlockState(spot), kept);
        }
        return done;
    }

    private static void note(ModParts held, Cause cause, ServerLevel level, BlockPos at, BlockState from, BlockState to, byte[] kept) {
        if (from == to) {
            return;
        }
        boolean same = from.getBlock() == to.getBlock();
        String action;
        switch (cause.kind()) {
            case BREAK -> {
                if (same) {
                    return;
                }
                action = "break";
            }
            case USE -> {
                boolean poured = cause.held() instanceof BucketItem;
                if (same && !poured && !(cause.held() instanceof BlockItem item && item.getBlock() == from.getBlock())) {
                    return;
                }
                action = to.isAir() || same && poured && to.getFluidState().isEmpty() ? "break" : "place";
            }
            case BLAST -> {
                if (from.isAir() || !to.isAir() && to.getFluidState().isEmpty()) {
                    return;
                }
                action = "explode";
            }
            case FIRE -> {
                if (same || from.isAir() || from.getBlock() instanceof BaseFireBlock) {
                    return;
                }
                action = "burn";
            }
            default -> {
                if (same) {
                    return;
                }
                action = "change";
            }
        }
        held.book().add(cause.who(), Bridge.dimensionId(level), at.getX(), at.getY(), at.getZ(), action,
                MojangLand.name(from), MojangLand.name(to), same ? null : kept);
        if (cause.player() != null) {
            held.touched(cause.player(), level, at, action.equals("break") ? from : to, action.equals("break"));
        }
    }

    public static void click(ServerPlayer player, Runnable run) {
        ModParts held = here();
        if (held == null) {
            run.run();
        } else if (held.driver().holds(player)) {
            player.containerMenu.sendAllDataToRemote();
        } else {
            held.chests().click(player, run);
        }
    }

    static void driven(ServerPlayer player, Runnable run) {
        ModParts held = here();
        if (held == null) {
            run.run();
        } else {
            held.chests().click(player, run);
        }
    }

    public static boolean held(ServerPlayer player) {
        ModParts held = here();
        return held != null && held.driver().holds(player);
    }

    public static boolean held(ServerPlayer player, ServerboundUseItemOnPacket packet) {
        BlockPos at = Bridge.hitOf(packet).getBlockPos();
        return held(player, Bridge.turnOf(packet), at, at.relative(Bridge.hitOf(packet).getDirection()));
    }

    public static boolean held(ServerPlayer player, ServerboundUseItemPacket packet) {
        return held(player, Bridge.turnOf(packet));
    }

    public static boolean held(ServerPlayer player, int sequence, BlockPos... touched) {
        if (!held(player)) {
            return false;
        }
        player.connection.ackBlockChangesUpTo(sequence);
        resend(player, touched);
        return true;
    }

    public static boolean punched(ServerPlayer player, BlockPos at, int sequence) {
        ModStudio studio = studio();
        if (studio == null || !studio.clicked(player, "left", at)) {
            return false;
        }
        player.connection.ackBlockChangesUpTo(sequence);
        resend(player, at);
        return true;
    }

    public static void arriving(ServerPlayer player) {
        ModStudio studio = studio();
        if (studio != null) {
            studio.arriving(player);
        }
    }

    public static Function<ServerPlayer, Component> said(Component usual) {
        ModStudio studio = studio();
        return studio == null || usual == null ? null : studio.said(usual);
    }

    public static boolean chatting(ServerPlayer player, PlayerChatMessage message) {
        ModStudio studio = player == null ? null : studio();
        return studio != null && studio.chatting(player, message.decoratedContent().getString());
    }

    public static Component chat(ServerPlayer player, PlayerChatMessage message) {
        ModStudio studio = player == null ? null : studio();
        return studio == null ? null : studio.chat(player, message, message.decoratedContent());
    }

    public static boolean commanding(ParseResults<CommandSourceStack> parsed, String line) {
        ModStudio studio = studio();
        ServerPlayer player = studio == null ? null : parsed.getContext().getSource().getPlayer();
        return player != null && studio.commanding(player, line, !parsed.getReader().canRead() || !parsed.getContext().getRange().isEmpty());
    }

    public static void entering(String name) {
        entering = name;
    }

    public static Component refused(Component usual) {
        ModStudio studio = usual == null ? null : studio();
        return studio == null ? null : studio.refused(usual, entering);
    }

    public static Component farewell(ServerPlayer player, Component why) {
        ModStudio studio = why == null ? null : studio();
        return studio == null ? null : studio.kicked(player, why);
    }

    public static Component motd() {
        ModStudio studio = studio();
        return studio == null ? null : studio.motd();
    }

    public static Component tabName(ServerPlayer player) {
        ModStudio studio = studio();
        return studio == null ? null : studio.tabName(player);
    }

    public static void counted(ServerPlayer player, Stat<?> stat, int amount) {
        ModStudio studio = studio();
        if (studio != null) {
            studio.rules().counted(player, stat, amount);
        }
    }

    public static void opening(ServerPlayer player, MenuProvider menu) {
        ModParts held = menu == null ? null : here();
        if (held != null) {
            held.eyes().titled(player, menu.getDisplayName());
        }
    }

    public static void bar(ServerBossEvent bar) {
        ModParts held = parts;
        if (held != null) {
            held.eyes().bar(bar);
        }
    }

    public static void kicked(ServerPlayer player, Component why) {
        ModParts held = parts;
        if (held != null && held.server().isRunning()) {
            held.people().note(player.getUUID(), "kick", why == null ? "" : why.getString());
        }
    }

    public static boolean award(ServerPlayer player, AdvancementHolder one, BooleanSupplier run) {
        ModParts held = here();
        if (held == null) {
            return run.getAsBoolean();
        }
        boolean before = player.getAdvancements().getOrStartProgress(one).isDone();
        boolean out = run.getAsBoolean();
        if (!before && player.getAdvancements().getOrStartProgress(one).isDone()) {
            one.value().display().map(Bridge::titleOf).ifPresent(title -> held.people().note(player.getUUID(), "advancement", title));
        }
        return out;
    }

    public static SocketAddress real(SocketAddress from) {
        ModParts held = parts;
        if (held == null || !(from instanceof InetSocketAddress one) || one.getAddress() == null) {
            return null;
        }
        String real = held.peers().realAddress(one.getAddress().getHostAddress());
        return real == null ? null : new InetSocketAddress(real, one.getPort());
    }
}
