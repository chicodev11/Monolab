package cc.mnlab.addon;

import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.util.IdentityHashMap;
import java.util.Map;
import java.util.Optional;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;

final class MojangWear {
    private static final int MOST_KNOWN = 512;
    private static final Map<Object, Optional<String>> KNOWN = new IdentityHashMap<>();

    private MojangWear() {}

    static String of(LivingEntity one) {
        return Wear.of(
                part(one.getItemBySlot(EquipmentSlot.HEAD)),
                part(one.getItemBySlot(EquipmentSlot.CHEST)),
                part(one.getItemBySlot(EquipmentSlot.LEGS)),
                part(one.getItemBySlot(EquipmentSlot.FEET)),
                one instanceof Player ? "" : part(one.getItemBySlot(EquipmentSlot.BODY)));
    }

    private static String part(ItemStack stack) {
        if (stack.isEmpty()) {
            return "";
        }
        var dyed = stack.get(DataComponents.DYED_COLOR);
        var trim = stack.get(DataComponents.TRIM);
        return Wear.part(
                BuiltInRegistries.ITEM.getKey(stack.getItem()).toString(),
                Bridge.assetOf(stack),
                dyed == null ? -1 : dyed.rgb() & 0xffffff,
                trim == null ? null : trim.pattern().getRegisteredName(),
                trim == null ? null : trim.material().getRegisteredName());
    }

    static String assetIn(Object worn) {
        if (worn == null) {
            return null;
        }
        if (KNOWN.size() > MOST_KNOWN) {
            KNOWN.clear();
        }
        return KNOWN.computeIfAbsent(worn, MojangWear::read).orElse(null);
    }

    private static Optional<String> read(Object worn) {
        for (Field field : worn.getClass().getDeclaredFields()) {
            if (Modifier.isStatic(field.getModifiers()) || field.getType() != Optional.class) {
                continue;
            }
            try {
                field.setAccessible(true);
                return ((Optional<?>) field.get(worn)).map(found -> {
                    String text = found.toString();
                    int name = text.indexOf(" / ");
                    return name < 0 ? text : text.substring(name + 3, text.length() - 1);
                });
            } catch (ReflectiveOperationException | RuntimeException closed) {
                return Optional.empty();
            }
        }
        return Optional.empty();
    }
}
