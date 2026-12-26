package cc.mnlab.addon;

import net.minecraft.core.HolderLookup;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.game.ClientboundPlayerRotationPacket;
import net.minecraft.resources.Identifier;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.sounds.SoundEvent;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.BossEvent;
import net.minecraft.world.entity.ai.attributes.AttributeInstance;
import net.minecraft.world.entity.ai.attributes.AttributeModifier;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.storage.TagValueInput;

final class Bridge {
    private static final Identifier DRIVEN = Identifier.fromNamespaceAndPath("monolab", "driven");

    private Bridge() {}

    static ServerLevel levelOf(ServerPlayer player) {
        return player.level();
    }

    static String assetOf(net.minecraft.world.item.ItemStack stack) {
        return MojangWear.assetIn(stack.get(net.minecraft.core.component.DataComponents.EQUIPPABLE));
    }

    static String dimensionId(ServerLevel level) {
        return level.dimension().identifier().toString();
    }

    static long timeOf(ServerLevel level) {
        return level.getDefaultClockTime();
    }

    static int bottom(ServerLevel level) {
        return level.getMinY();
    }

    static int top(ServerLevel level) {
        return level.getMaxY() + 1;
    }

    static void load(BlockEntity block, CompoundTag tag, HolderLookup.Provider lookup) {
        block.loadWithComponents(TagValueInput.create(ProblemReporter.DISCARDING, lookup, tag));
    }

    static void pick(ServerPlayer player, int slot) {
        player.getInventory().setSelectedSlot(slot);
        player.stopUsingItem();
        player.connection.send(new net.minecraft.network.protocol.game.ClientboundSetHeldSlotPacket(slot));
    }

    static boolean touch(ServerPlayer player, net.minecraft.world.entity.Entity one, net.minecraft.world.InteractionHand hand) {
        return player.interactOn(one, hand, new net.minecraft.world.phys.Vec3(0, one.getBbHeight() / 2, 0)).consumesAction();
    }

    static void click(ServerPlayer player, net.minecraft.world.inventory.AbstractContainerMenu menu, int slot, int button, boolean shift) {
        var kind = shift ? net.minecraft.world.inventory.ContainerInput.QUICK_MOVE : net.minecraft.world.inventory.ContainerInput.PICKUP;
        menu.clicked(slot, button, kind, player);
        menu.broadcastChanges();
    }

    static int selected(Inventory inventory) {
        return inventory.getSelectedSlot();
    }

    static void turn(ServerPlayer player, float yaw, float pitch) {
        player.setYRot(yaw);
        player.setXRot(pitch);
        player.connection.send(new ClientboundPlayerRotationPacket(yaw, false, pitch, false));
    }

    static boolean look(ServerPlayer player, float yaw, float pitch) {
        player.connection.send(new ClientboundPlayerRotationPacket(yaw, false, pitch, false));
        return true;
    }

    static boolean operator(ServerPlayer player) {
        return net.minecraft.commands.Commands.LEVEL_GAMEMASTERS.check(player.permissions());
    }

    static net.minecraft.network.chat.Style hinted(net.minecraft.network.chat.Style style, Component text) {
        return style.withHoverEvent(new net.minecraft.network.chat.HoverEvent.ShowText(text));
    }

    static net.minecraft.network.chat.Style linked(net.minecraft.network.chat.Style style, String action, String value) {
        try {
            return style.withClickEvent(switch (action) {
                case "open_url" -> new net.minecraft.network.chat.ClickEvent.OpenUrl(java.net.URI.create(value));
                case "suggest_command" -> new net.minecraft.network.chat.ClickEvent.SuggestCommand(value);
                case "copy_to_clipboard" -> new net.minecraft.network.chat.ClickEvent.CopyToClipboard(value);
                case "change_page" -> new net.minecraft.network.chat.ClickEvent.ChangePage(Integer.parseInt(value.trim()));
                default -> new net.minecraft.network.chat.ClickEvent.RunCommand(value);
            });
        } catch (IllegalArgumentException bad) {
            return style;
        }
    }

    static ServerBossEvent bar(Component text) {
        return new ServerBossEvent(java.util.UUID.randomUUID(), text, BossEvent.BossBarColor.RED, BossEvent.BossBarOverlay.PROGRESS);
    }

    static void hold(AttributeInstance value) {
        value.removeModifier(DRIVEN);
        value.addTransientModifier(new AttributeModifier(DRIVEN, -1, AttributeModifier.Operation.ADD_MULTIPLIED_TOTAL));
    }

    static void free(AttributeInstance value) {
        value.removeModifier(DRIVEN);
    }

    static String soundId(SoundEvent sound) {
        return sound.location().toString();
    }

    static int swing(ServerPlayer player) {
        return player.isSwinging() ? Math.round(player.getSwingAnimation(1f) * 1000) : -1;
    }

    private static final net.minecraft.server.level.TicketType PREGEN = new net.minecraft.server.level.TicketType(0, net.minecraft.server.level.TicketType.FLAG_LOADING);

    static void keep(ServerLevel level, net.minecraft.world.level.ChunkPos at, boolean on) {
        if (on) {
            level.getChunkSource().addTicketWithRadius(PREGEN, at, 0);
        } else {
            level.getChunkSource().removeTicketWithRadius(PREGEN, at, 0);
        }
    }

    private static final double FAR_UP = 1_000_000;

    static void shove(ServerPlayer player, net.minecraft.world.phys.Vec3 by) {
        player.connection.send(new net.minecraft.network.protocol.game.ClientboundExplodePacket(
                new net.minecraft.world.phys.Vec3(player.getX(), FAR_UP, player.getZ()), 0, 0, java.util.Optional.of(by),
                net.minecraft.core.particles.ParticleTypes.SMOKE, net.minecraft.core.Holder.direct(net.minecraft.sounds.SoundEvents.EMPTY),
                net.minecraft.util.random.WeightedList.of(), false));
    }

    static void push(ServerPlayer player) {
        player.syncVelocity = true;
    }

    static void wave(ServerPlayer player) {
        player.swing(net.minecraft.world.InteractionHand.MAIN_HAND, player.getMainHandItem().getAttackAnimation(), true);
    }

    static String titleOf(net.minecraft.advancements.DisplayInfo look) {
        return look.announceToChat() || !look.hidden() ? look.title().getString() : null;
    }

    static net.minecraft.world.phys.BlockHitResult hitOf(net.minecraft.network.protocol.game.ServerboundUseItemOnPacket packet) {
        return packet.hitResult();
    }

    static int turnOf(net.minecraft.network.protocol.game.ServerboundUseItemOnPacket packet) {
        return packet.sequence();
    }

    static int turnOf(net.minecraft.network.protocol.game.ServerboundUseItemPacket packet) {
        return packet.sequence();
    }
}
