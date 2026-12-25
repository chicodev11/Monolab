package cc.mnlab.addon;

import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.Equippable;
import org.bukkit.entity.LivingEntity;
import org.bukkit.inventory.EntityEquipment;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ArmorMeta;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.inventory.meta.LeatherArmorMeta;

final class PaperWear {
    private static final int UNDYED = 0xA06540;
    private static volatile boolean modern = true;
    private static volatile boolean bodied = true;

    private static final class Modern {
        static String asset(ItemStack stack) {
            Equippable worn = stack.getData(DataComponentTypes.EQUIPPABLE);
            return worn == null || worn.assetId() == null ? null : worn.assetId().asString();
        }
    }

    private PaperWear() {}

    static String of(LivingEntity one) {
        EntityEquipment own = one.getEquipment();
        return own == null ? null : Wear.of(
                part(own.getHelmet()), part(own.getChestplate()), part(own.getLeggings()), part(own.getBoots()), part(body(own)));
    }

    static String hand(LivingEntity one) {
        EntityEquipment own = one.getEquipment();
        ItemStack held = own == null ? null : own.getItemInMainHand();
        return held == null || held.isEmpty() ? null : held.getType().getKey().toString();
    }

    private static ItemStack body(EntityEquipment own) {
        if (!bodied || own.getHolder() instanceof org.bukkit.entity.Player) {
            return null;
        }
        try {
            return own.getItem(EquipmentSlot.BODY);
        } catch (IllegalArgumentException none) {
            return null;
        } catch (LinkageError older) {
            bodied = false;
            return null;
        }
    }

    private static String asset(ItemStack stack) {
        if (!modern) {
            return null;
        }
        try {
            return Modern.asset(stack);
        } catch (LinkageError | RuntimeException older) {
            modern = false;
            return null;
        }
    }

    private static String part(ItemStack stack) {
        if (stack == null || stack.isEmpty()) {
            return "";
        }
        int color = -1;
        String pattern = null;
        String material = null;
        if (stack.hasItemMeta()) {
            ItemMeta meta = stack.getItemMeta();
            if (meta instanceof LeatherArmorMeta leather && leather.getColor().asRGB() != UNDYED) {
                color = leather.getColor().asRGB();
            }
            if (meta instanceof ArmorMeta armor && armor.hasTrim()) {
                pattern = armor.getTrim().getPattern().key().asString();
                material = armor.getTrim().getMaterial().key().asString();
            }
        }
        return Wear.part(stack.getType().getKey().toString(), asset(stack), color, pattern, material);
    }
}
