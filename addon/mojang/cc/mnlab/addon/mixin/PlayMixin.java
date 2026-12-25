package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import net.minecraft.network.protocol.game.ServerboundContainerClickPacket;
import net.minecraft.network.protocol.game.ServerboundInteractPacket;
import net.minecraft.network.protocol.game.ServerboundPlayerActionPacket;
import net.minecraft.network.protocol.game.ServerboundUseItemOnPacket;
import net.minecraft.network.protocol.game.ServerboundUseItemPacket;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerGamePacketListenerImpl.class)
abstract class PlayMixin {
    @Shadow
    public ServerPlayer player;

    @WrapMethod(method = "handleContainerClick", require = 0)
    private void monolab$click(ServerboundContainerClickPacket packet, Operation<Void> run) {
        Causes.click(player, () -> run.call(packet));
    }

    @Inject(method = "handleUseItemOn", at = @At("HEAD"), cancellable = true, require = 0)
    private void monolab$useOn(ServerboundUseItemOnPacket packet, CallbackInfo info) {
        if (Causes.held(player, packet)) {
            info.cancel();
        }
    }

    @Inject(method = "handleUseItem", at = @At("HEAD"), cancellable = true, require = 0)
    private void monolab$use(ServerboundUseItemPacket packet, CallbackInfo info) {
        if (Causes.held(player, packet)) {
            info.cancel();
        }
    }

    @Inject(method = "handlePlayerAction", at = @At("HEAD"), cancellable = true, require = 0)
    private void monolab$act(ServerboundPlayerActionPacket packet, CallbackInfo info) {
        if (Causes.held(player, packet.getSequence(), packet.getPos())
                || packet.getAction() == ServerboundPlayerActionPacket.Action.START_DESTROY_BLOCK && Causes.punched(player, packet.getPos(), packet.getSequence())) {
            info.cancel();
        }
    }

    @Inject(method = "handleInteract", at = @At("HEAD"), cancellable = true, require = 0)
    private void monolab$touch(ServerboundInteractPacket packet, CallbackInfo info) {
        if (Causes.held(player)) {
            info.cancel();
        }
    }

    @Inject(method = "handleAttack", at = @At("HEAD"), cancellable = true, require = 0)
    private void monolab$attack(CallbackInfo info) {
        if (Causes.held(player)) {
            info.cancel();
        }
    }
}
