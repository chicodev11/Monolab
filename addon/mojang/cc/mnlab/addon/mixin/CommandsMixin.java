package cc.mnlab.addon.mixin;

import cc.mnlab.addon.Causes;
import com.mojang.brigadier.ParseResults;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Commands.class)
abstract class CommandsMixin {
    @Inject(method = "performCommand", at = @At("HEAD"), cancellable = true, require = 0)
    private void monolab$commanding(ParseResults<CommandSourceStack> parsed, String line, CallbackInfo info) {
        if (Causes.commanding(parsed, line)) {
            info.cancel();
        }
    }
}
