package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.state.BlockState;
import org.spongepowered.asm.mixin.Mixin;

@Mixin(Level.class)
abstract class LevelMixin {
    @WrapMethod(method = "setBlock(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/state/BlockState;II)Z", require = 0)
    private boolean monolab$set(BlockPos at, BlockState state, int flags, int limit, Operation<Boolean> run) {
        return Causes.idle() ? run.call(at, state, flags, limit) : Causes.set((Level) (Object) this, at, () -> run.call(at, state, flags, limit));
    }
}
