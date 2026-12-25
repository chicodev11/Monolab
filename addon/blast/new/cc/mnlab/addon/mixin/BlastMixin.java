package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.Explosion;
import net.minecraft.world.level.ServerExplosion;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;

@Mixin(ServerExplosion.class)
abstract class BlastMixin {
    @Shadow
    @Final
    private ServerLevel level;

    @WrapMethod(method = "interactWithBlocks", require = 0)
    private void monolab$blast(List<BlockPos> all, Operation<Void> run) {
        Explosion here = (Explosion) this;
        Causes.blast(level, here.getDirectSourceEntity(), here.getIndirectSourceEntity(), () -> run.call(all));
    }
}
