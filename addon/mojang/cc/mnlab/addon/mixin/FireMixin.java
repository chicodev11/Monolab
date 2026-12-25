package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.util.RandomSource;
import net.minecraft.world.level.block.FireBlock;
import net.minecraft.world.level.block.state.BlockState;
import org.spongepowered.asm.mixin.Mixin;

@Mixin(FireBlock.class)
abstract class FireMixin {
    @WrapMethod(method = "tick", require = 0)
    private void monolab$burn(BlockState state, ServerLevel level, BlockPos at, RandomSource random, Operation<Void> run) {
        Causes.burning(() -> run.call(state, level, at, random));
    }
}
