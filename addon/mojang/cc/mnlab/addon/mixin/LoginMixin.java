package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import net.minecraft.server.network.ServerLoginPacketListenerImpl;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerLoginPacketListenerImpl.class)
abstract class LoginMixin {
    @Shadow
    private String requestedUsername;

    @Inject(method = "verifyLoginAndFinishConnectionSetup", at = @At("HEAD"), require = 0)
    private void monolab$entering(CallbackInfo info) {
        Causes.entering(requestedUsername);
    }

    @Inject(method = "verifyLoginAndFinishConnectionSetup", at = @At("RETURN"), require = 0)
    private void monolab$entered(CallbackInfo info) {
        Causes.entering(null);
    }
}
