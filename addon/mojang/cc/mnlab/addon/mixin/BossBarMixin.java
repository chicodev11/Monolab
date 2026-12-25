package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerPlayer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerBossEvent.class)
abstract class BossBarMixin {
    @Inject(method = "addPlayer", at = @At("HEAD"), require = 0)
    private void monolab$add(ServerPlayer player, CallbackInfo info) {
        Causes.bar((ServerBossEvent) (Object) this);
    }
}
