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
