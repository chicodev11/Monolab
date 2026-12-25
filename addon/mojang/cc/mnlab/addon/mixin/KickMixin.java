package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import net.minecraft.network.DisconnectionDetails;
import net.minecraft.server.network.ServerCommonPacketListenerImpl;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerCommonPacketListenerImpl.class)
abstract class KickMixin {
    @Inject(method = "disconnect(Lnet/minecraft/network/DisconnectionDetails;)V", at = @At("HEAD"), require = 0)
    private void monolab$kick(DisconnectionDetails why, CallbackInfo info) {
        if ((Object) this instanceof ServerGamePacketListenerImpl game) {
            Causes.kicked(game.player, why.reason());
        }
    }
}
