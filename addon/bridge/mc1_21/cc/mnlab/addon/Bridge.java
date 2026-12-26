package cc.mnlab.addon;

import net.minecraft.core.HolderLookup;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.sounds.SoundEvent;
import net.minecraft.world.BossEvent;
import net.minecraft.world.entity.ai.attributes.AttributeInstance;
import net.minecraft.world.entity.ai.attributes.AttributeModifier;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.level.block.entity.BlockEntity;

final class Bridge {
    private static final ResourceLocation DRIVEN = ResourceLocation.fromNamespaceAndPath("monolab", "driven");

    private Bridge() {}

    static ServerLevel levelOf(ServerPlayer player) {
        return player.serverLevel();
    }

    static String assetOf(net.minecraft.world.item.ItemStack stack) {
        if (!(stack.getItem() instanceof net.minecraft.world.item.ArmorItem armor) || armor.getMaterial().value().layers().isEmpty()) {
            return null;
        }
        ResourceLocation look = armor.getMaterial().value().layers().get(0).texture(false);
        String path = look.getPath();
        return look.getNamespace() + ":" + path.substring(path.lastIndexOf('/') + 1).replaceFirst("_layer_1.*$", "");
    }

    static String dimensionId(ServerLevel level) {
        return level.dimension().location().toString();
    }

    static long timeOf(ServerLevel level) {
        return level.getDayTime();
    }

    static int bottom(ServerLevel level) {
        return level.getMinBuildHeight();
    }

    static int top(ServerLevel level) {
        return level.getMaxBuildHeight();
    }

    static void load(BlockEntity block, CompoundTag tag, HolderLookup.Provider lookup) {
        block.loadWithComponents(tag, lookup);
    }

    static void pick(ServerPlayer player, int slot) {
        player.getInventory().selected = slot;
        player.stopUsingItem();
        player.connection.send(new net.minecraft.network.protocol.game.ClientboundSetCarriedItemPacket(slot));
    }

    static boolean touch(ServerPlayer player, net.minecraft.world.entity.Entity one, net.minecraft.world.InteractionHand hand) {
        return player.interactOn(one, hand).consumesAction();
    }

    static void click(ServerPlayer player, net.minecraft.world.inventory.AbstractContainerMenu menu, int slot, int button, boolean shift) {
        var kind = shift ? net.minecraft.world.inventory.ClickType.QUICK_MOVE : net.minecraft.world.inventory.ClickType.PICKUP;
        menu.clicked(slot, button, kind, player);
        menu.broadcastChanges();
    }

    static int selected(Inventory inventory) {
        return inventory.selected;
    }

    static void turn(ServerPlayer player, float yaw, float pitch) {
        player.connection.teleport(0, 0, 0, yaw, pitch, java.util.EnumSet.of(
                net.minecraft.world.entity.RelativeMovement.X, net.minecraft.world.entity.RelativeMovement.Y, net.minecraft.world.entity.RelativeMovement.Z));
    }

    static boolean look(ServerPlayer player, float yaw, float pitch) {
        return false;
    }

    static boolean operator(ServerPlayer player) {
        return player.hasPermissions(2);
    }

    static net.minecraft.network.chat.Style hinted(net.minecraft.network.chat.Style style, Component text) {
        return style.withHoverEvent(new net.minecraft.network.chat.HoverEvent(net.minecraft.network.chat.HoverEvent.Action.SHOW_TEXT, text));
    }

    static net.minecraft.network.chat.Style linked(net.minecraft.network.chat.Style style, String action, String value) {
        return style.withClickEvent(new net.minecraft.network.chat.ClickEvent(
                net.minecraft.network.chat.ClickEvent.Action.valueOf(action.toUpperCase(java.util.Locale.ROOT)), value));
    }

    static ServerBossEvent bar(Component text) {
        return new ServerBossEvent(text, BossEvent.BossBarColor.RED, BossEvent.BossBarOverlay.PROGRESS);
    }

    static void hold(AttributeInstance value) {
        value.removeModifier(DRIVEN);
        value.addTransientModifier(new AttributeModifier(DRIVEN, -1, AttributeModifier.Operation.ADD_MULTIPLIED_TOTAL));
    }

    static void free(AttributeInstance value) {
        value.removeModifier(DRIVEN);
    }

    static String soundId(SoundEvent sound) {
        return sound.getLocation().toString();
    }

    static int swing(ServerPlayer player) {
        return player.swinging ? Math.max(0, player.swingTime) : -1;
    }

    private static final net.minecraft.server.level.TicketType<net.minecraft.world.level.ChunkPos> PREGEN =
            net.minecraft.server.level.TicketType.create("monolab_pregen", java.util.Comparator.comparingLong(net.minecraft.world.level.ChunkPos::toLong));

    static void keep(ServerLevel level, net.minecraft.world.level.ChunkPos at, boolean on) {
        if (on) {
            level.getChunkSource().addRegionTicket(PREGEN, at, 0, at);
        } else {
            level.getChunkSource().removeRegionTicket(PREGEN, at, 0, at);
        }
    }

    private static final double FAR_UP = 1_000_000;

    static void shove(ServerPlayer player, net.minecraft.world.phys.Vec3 by) {
        player.connection.send(new net.minecraft.network.protocol.game.ClientboundExplodePacket(
                player.getX(), FAR_UP, player.getZ(), 0, java.util.List.of(), by, net.minecraft.world.level.Explosion.BlockInteraction.KEEP,
                net.minecraft.core.particles.ParticleTypes.SMOKE, net.minecraft.core.particles.ParticleTypes.SMOKE,
                net.minecraft.core.Holder.direct(net.minecraft.sounds.SoundEvents.EMPTY)));
    }

    static void push(ServerPlayer player) {
        player.hurtMarked = true;
    }

    static void wave(ServerPlayer player) {
        player.swing(net.minecraft.world.InteractionHand.MAIN_HAND, true);
    }

    static String titleOf(net.minecraft.advancements.DisplayInfo look) {
        return look.shouldAnnounceChat() || !look.isHidden() ? look.getTitle().getString() : null;
    }

    static net.minecraft.world.phys.BlockHitResult hitOf(net.minecraft.network.protocol.game.ServerboundUseItemOnPacket packet) {
        return packet.getHitResult();
    }

    static int turnOf(net.minecraft.network.protocol.game.ServerboundUseItemOnPacket packet) {
        return packet.getSequence();
    }

    static int turnOf(net.minecraft.network.protocol.game.ServerboundUseItemPacket packet) {
        return packet.getSequence();
    }
}
