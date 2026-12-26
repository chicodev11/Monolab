package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.block.state.BlockState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerLevel.class)
abstract class ServerLevelMixin {
    @WrapMethod(method = "tickNonPassenger", require = 0)
    private void monolab$tick(Entity entity, Operation<Void> run) {
        Causes.ticking(entity, () -> run.call(entity));
    }

    @Inject(method = "sendBlockUpdated", at = @At("HEAD"), require = 0)
    private void monolab$sent(BlockPos at, BlockState before, BlockState after, int flags, CallbackInfo info) {
        Causes.sent((ServerLevel) (Object) this, at, after);
    }
}
