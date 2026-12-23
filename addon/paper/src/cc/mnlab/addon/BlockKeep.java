package cc.mnlab.addon;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.Random;
import org.bukkit.Bukkit;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.block.Chest;
import org.bukkit.block.TileState;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.structure.Mirror;
import org.bukkit.block.structure.StructureRotation;
import org.bukkit.inventory.BlockInventoryHolder;
import org.bukkit.inventory.Inventory;
import org.bukkit.structure.Structure;
import org.bukkit.util.BlockVector;

final class BlockKeep {
    private static final int LONGEST = 256 * 1024;

    private BlockKeep() {}

    static byte[] save(Block block) {
        if (!(block.getState(false) instanceof TileState)) {
            return null;
        }
        try {
            Structure structure = Bukkit.getStructureManager().createStructure();
            structure.fill(block.getLocation(), new BlockVector(1, 1, 1), false);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            Bukkit.getStructureManager().saveStructure(out, structure);
            return out.size() > LONGEST ? null : out.toByteArray();
        } catch (Exception skipped) {
            return null;
        }
    }

    static void put(Block block, BlockData target, byte[] nbt, boolean items) throws Exception {
        Inventory open = inventory(block);
        if (open != null) {
            open.close();
        }
        if (nbt != null) {
            Structure structure = Bukkit.getStructureManager().loadStructure(new ByteArrayInputStream(nbt));
            block.setType(org.bukkit.Material.AIR, false);
            structure.place(block.getLocation(), false, StructureRotation.NONE, Mirror.NONE, 0, 1f, new Random(0));
        }
        block.setBlockData(target, block.isLiquid());
        if (nbt != null && !items) {
            Inventory inside = inventory(block);
            if (inside != null) {
                inside.clear();
            }
        }
    }

    private static Inventory inventory(Block block) {
        BlockState state = block.getState(false);
        if (state instanceof Chest chest) {
            return chest.getBlockInventory();
        }
        return state instanceof BlockInventoryHolder holder ? holder.getInventory() : null;
    }
}
