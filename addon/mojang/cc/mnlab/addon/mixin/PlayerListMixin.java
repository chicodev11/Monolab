package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import com.llamalad7.mixinextras.sugar.Local;
import java.util.function.Function;
import net.minecraft.network.Connection;
import net.minecraft.network.chat.ChatType;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.OutgoingChatMessage;
import net.minecraft.network.chat.PlayerChatMessage;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.CommonListenerCookie;
import net.minecraft.server.players.PlayerList;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(PlayerList.class)
abstract class PlayerListMixin {
    @Inject(method = "placeNewPlayer", at = @At("HEAD"), require = 0)
    private void monolab$arriving(Connection connection, ServerPlayer player, CommonListenerCookie cookie, CallbackInfo info) {
        Causes.arriving(player);
    }

    @Inject(method = "placeNewPlayer", at = @At("RETURN"), require = 0)
    private void monolab$arrived(Connection connection, ServerPlayer player, CommonListenerCookie cookie, CallbackInfo info) {
        Causes.arriving(null);
    }

    @Inject(method = "broadcastSystemMessage(Lnet/minecraft/network/chat/Component;Z)V", at = @At("HEAD"), cancellable = true, require = 0)
    private void monolab$said(Component text, boolean overlay, CallbackInfo info) {
        Function<ServerPlayer, Component> ours = Causes.said(text);
        if (ours != null) {
            info.cancel();
            ((PlayerList) (Object) this).broadcastSystemMessage(text, ours, overlay);
        }
    }

    @Inject(method = "broadcastChatMessage(Lnet/minecraft/network/chat/PlayerChatMessage;Lnet/minecraft/server/level/ServerPlayer;Lnet/minecraft/network/chat/ChatType$Bound;)V",
            at = @At("HEAD"), cancellable = true, require = 0)
    private void monolab$chatting(PlayerChatMessage message, ServerPlayer sender, ChatType.Bound kind, CallbackInfo info) {
        if (Causes.chatting(sender, message)) {
            info.cancel();
        }
    }

    @WrapOperation(method = "broadcastChatMessage(Lnet/minecraft/network/chat/PlayerChatMessage;Ljava/util/function/Predicate;Lnet/minecraft/server/level/ServerPlayer;Lnet/minecraft/network/chat/ChatType$Bound;)V",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/server/level/ServerPlayer;sendChatMessage(Lnet/minecraft/network/chat/OutgoingChatMessage;ZLnet/minecraft/network/chat/ChatType$Bound;)V"), require = 0)
    private void monolab$chat(ServerPlayer to, OutgoingChatMessage out, boolean filtered, ChatType.Bound kind, Operation<Void> run,
            @Local(argsOnly = true) PlayerChatMessage message, @Local(argsOnly = true) ServerPlayer sender) {
        Component ours = Causes.chat(sender, message);
        if (ours == null) {
            run.call(to, out, filtered, kind);
        } else {
            to.sendSystemMessage(ours);
        }
    }

    @Inject(method = "canPlayerLogin", at = @At("RETURN"), cancellable = true, require = 0)
    private void monolab$refused(CallbackInfoReturnable<Component> info) {
        Component ours = Causes.refused(info.getReturnValue());
        if (ours != null) {
            info.setReturnValue(ours);
        }
    }
}
