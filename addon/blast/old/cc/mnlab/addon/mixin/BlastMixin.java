package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.level.Explosion;
import net.minecraft.world.level.Level;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;

@Mixin(Explosion.class)
abstract class BlastMixin {
    @Shadow
    @Final
    private Level level;

    @Shadow
    public abstract Entity getDirectSourceEntity();

    @Shadow
    public abstract LivingEntity getIndirectSourceEntity();

    @WrapMethod(method = "finalizeExplosion", require = 0)
    private void monolab$blast(boolean particles, Operation<Void> run) {
        Causes.blast(level, getDirectSourceEntity(), getIndirectSourceEntity(), () -> run.call(particles));
    }
}
