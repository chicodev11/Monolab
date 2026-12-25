package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.List;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;

final class Regions {
    static final boolean FOLIA = folia();

    private Regions() {}

    private static boolean folia() {
        try {
            Class.forName("io.papermc.paper.threadedregions.RegionizedServer");
            return true;
        } catch (ClassNotFoundException paper) {
            return false;
        }
    }

    static List<Entity> near(Player player, double wide, double high) {
        if (!FOLIA) {
            return player.getNearbyEntities(wide, high, wide);
        }
        Location at = player.getLocation();
        World world = at.getWorld();
        List<Entity> out = new ArrayList<>();
        for (int x = (int) Math.floor((at.getX() - wide) / 16); x <= (int) Math.floor((at.getX() + wide) / 16); x++) {
            for (int z = (int) Math.floor((at.getZ() - wide) / 16); z <= (int) Math.floor((at.getZ() + wide) / 16); z++) {
                if (!Bukkit.isOwnedByCurrentRegion(world, x, z) || !world.isChunkLoaded(x, z)) {
                    continue;
                }
                for (Entity one : world.getChunkAt(x, z).getEntities()) {
                    Location spot = one.getLocation();
                    if (one != player && Math.abs(spot.getX() - at.getX()) <= wide && Math.abs(spot.getY() - at.getY()) <= high
                            && Math.abs(spot.getZ() - at.getZ()) <= wide) {
                        out.add(one);
                    }
                }
            }
        }
        return out;
    }
}
