package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import net.minecraft.advancements.AdvancementHolder;
import net.minecraft.server.PlayerAdvancements;
import net.minecraft.server.level.ServerPlayer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;

@Mixin(PlayerAdvancements.class)
abstract class AdvancementsMixin {
    @Shadow
    private ServerPlayer player;

    @WrapMethod(method = "award", require = 0)
    private boolean monolab$award(AdvancementHolder one, String step, Operation<Boolean> run) {
        return Causes.award(player, one, () -> run.call(one, step));
    }
}
