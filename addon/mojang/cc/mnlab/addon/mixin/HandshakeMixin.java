package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import java.net.SocketAddress;
import net.minecraft.network.Connection;
import net.minecraft.network.protocol.handshake.ClientIntentionPacket;
import net.minecraft.server.network.ServerHandshakePacketListenerImpl;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerHandshakePacketListenerImpl.class)
abstract class HandshakeMixin {
    @Shadow
    @Final
    private Connection connection;

    @Inject(method = "handleIntention", at = @At("HEAD"), require = 0)
    private void monolab$real(ClientIntentionPacket packet, CallbackInfo info) {
        SocketAddress real = Causes.real(connection.getRemoteAddress());
        if (real != null && (Object) connection instanceof AddressMixin one) {
            one.monolab$address(real);
        }
    }
}
