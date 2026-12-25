package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.level.ServerPlayerGameMode;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.minecraft.world.phys.BlockHitResult;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;

@Mixin(ServerPlayerGameMode.class)
abstract class GameModeMixin {
    @Shadow
    @Final
    protected ServerPlayer player;

    @WrapMethod(method = "destroyBlock", require = 0)
    private boolean monolab$destroy(BlockPos at, Operation<Boolean> run) {
        return Causes.breaking(player, at, () -> run.call(at));
    }

    @WrapMethod(method = "useItemOn", require = 0)
    private InteractionResult monolab$useOn(
            ServerPlayer who, Level level, ItemStack stack, InteractionHand hand, BlockHitResult hit, Operation<InteractionResult> run) {
        return Causes.using(who, stack, hand, hit, () -> run.call(who, level, stack, hand, hit));
    }

    @WrapMethod(method = "useItem", require = 0)
    private InteractionResult monolab$use(ServerPlayer who, Level level, ItemStack stack, InteractionHand hand, Operation<InteractionResult> run) {
        return Causes.using(who, stack, hand, null, () -> run.call(who, level, stack, hand));
    }
}
