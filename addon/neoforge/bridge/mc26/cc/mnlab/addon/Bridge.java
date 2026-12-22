package cc.mnlab.addon;

import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;

final class Bridge {
    private Bridge() {}

    static ServerLevel levelOf(ServerPlayer player) {
        return player.level();
    }

    static String dimensionId(ServerLevel level) {
        return level.dimension().identifier().toString();
    }

    static long timeOf(ServerLevel level) {
        return level.getDefaultClockTime();
    }
}
