package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import cc.mnlab.addon.Restatus;
import com.llamalad7.mixinextras.injector.ModifyExpressionValue;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.status.ServerStatus;
import net.minecraft.server.MinecraftServer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;

@Mixin(MinecraftServer.class)
abstract class ServerMixin implements Restatus {
    @Shadow
    private ServerStatus status;

    @Shadow
    private ServerStatus buildServerStatus() {
        throw new AssertionError();
    }

    @Override
    public void monolab$restatus() {
        status = buildServerStatus();
    }

    @ModifyExpressionValue(method = "buildServerStatus",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/network/chat/Component;nullToEmpty(Ljava/lang/String;)Lnet/minecraft/network/chat/Component;"), require = 0)
    private Component monolab$motd(Component usual) {
        Component ours = Causes.motd();
        return ours == null ? usual : ours;
    }
}
