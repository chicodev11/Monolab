package cc.mnlab.addon.mixin;

import java.net.SocketAddress;
import net.minecraft.network.Connection;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

@Mixin(Connection.class)
interface AddressMixin {
    @Accessor("address")
    void monolab$address(SocketAddress address);
}
