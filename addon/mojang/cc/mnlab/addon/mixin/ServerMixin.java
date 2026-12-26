package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import cc.mnlab.addon.Restatus;
import com.llamalad7.mixinextras.injector.ModifyExpressionValue;
import java.util.function.BooleanSupplier;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.status.ServerStatus;
import net.minecraft.server.MinecraftServer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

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

    @Unique
    private int monolab$before;

    @Inject(method = "tickServer", at = @At("HEAD"))
    private void monolab$ticking(BooleanSupplier time, CallbackInfo info) {
        monolab$before = ((MinecraftServer) (Object) this).getTickCount();
    }

    @Inject(method = "tickServer", at = @At("RETURN"))
    private void monolab$ticked(BooleanSupplier time, CallbackInfo info) {
        MinecraftServer server = (MinecraftServer) (Object) this;
        if (server.getTickCount() == monolab$before) {
            Causes.resting(server);
        }
    }

    @ModifyExpressionValue(method = "tickServer",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/server/MinecraftServer;pauseWhileEmptySeconds()I"), require = 0)
    private int monolab$stayUp(int usual) {
        return Causes.awake() ? 0 : usual;
    }

    @ModifyExpressionValue(method = "tickServer",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/server/MinecraftServer;pauseWhenEmptySeconds()I"), require = 0)
    private int monolab$stayAwake(int usual) {
        return Causes.awake() ? 0 : usual;
    }

    @ModifyExpressionValue(method = "buildServerStatus",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/network/chat/Component;nullToEmpty(Ljava/lang/String;)Lnet/minecraft/network/chat/Component;"), require = 0)
    private Component monolab$motd(Component usual) {
        Component ours = Causes.motd();
        return ours == null ? usual : ours;
    }
}
