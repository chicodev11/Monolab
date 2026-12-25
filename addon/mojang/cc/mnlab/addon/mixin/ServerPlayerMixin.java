package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import java.util.OptionalInt;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stat;
import net.minecraft.world.MenuProvider;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(ServerPlayer.class)
abstract class ServerPlayerMixin {
    @Inject(method = "openMenu(Lnet/minecraft/world/MenuProvider;)Ljava/util/OptionalInt;", at = @At("HEAD"), require = 0)
    private void monolab$open(MenuProvider menu, CallbackInfoReturnable<OptionalInt> info) {
        Causes.opening((ServerPlayer) (Object) this, menu);
    }

    @Inject(method = "getTabListDisplayName", at = @At("RETURN"), cancellable = true, require = 0)
    private void monolab$tabName(CallbackInfoReturnable<Component> info) {
        Component name = Causes.tabName((ServerPlayer) (Object) this);
        if (name != null) {
            info.setReturnValue(name);
        }
    }

    @Inject(method = "awardStat(Lnet/minecraft/stats/Stat;I)V", at = @At("HEAD"), require = 0)
    private void monolab$counted(Stat<?> stat, int amount, CallbackInfo info) {
        Causes.counted((ServerPlayer) (Object) this, stat, amount);
    }
}
