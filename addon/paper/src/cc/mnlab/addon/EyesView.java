package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.legacy.LegacyComponentSerializer;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.boss.DragonBattle;
import org.bukkit.boss.KeyedBossBar;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Wither;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.Damageable;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.potion.PotionEffect;

final class EyesView {
    private static final int HOTBAR = 9;
    private static final int OWN = 36;
    private static final int MOST_SLOTS = 54;
    private static final int LONGEST_NAME = 80;
    private static final int BOSS_REACH = 100;

    private EyesView() {}

    static String of(Player player, PacketEar ear, PlayerDriver driver) {
        PlayerInventory own = player.getInventory();
        Json out = new Json()
                .put("uuid", player.getUniqueId().toString())
                .put("mode", player.getGameMode().name().toLowerCase(Locale.ROOT))
                .put("health", player.getHealth())
                .put("maxHealth", attribute(player, "max_health", 20))
                .put("absorption", player.getAbsorptionAmount())
                .put("food", (long) player.getFoodLevel())
                .put("armor", attribute(player, "armor", 0))
                .put("air", (long) player.getRemainingAir())
                .put("maxAir", (long) player.getMaximumAir())
                .put("level", (long) player.getLevel())
                .put("xp", (long) Math.round(player.getExp() * 100))
                .put("selected", (long) own.getHeldItemSlot())
                .raw("slots", items(own, 0, HOTBAR))
                .raw("offhand", item(own.getItemInOffHand()));
        List<String> effects = new ArrayList<>();
        for (PotionEffect one : player.getActivePotionEffects()) {
            if (one.hasIcon()) {
                effects.add(new Json()
                        .put("id", one.getType().getKey().toString())
                        .put("level", (long) one.getAmplifier() + 1)
                        .put("seconds", one.isInfinite() ? -1L : one.getDuration() / 20)
                        .end());
            }
        }
        out.raw("effects", list(effects));
        List<String> bosses = new ArrayList<>();
        for (BossBar one : player.activeBossBars()) {
            bosses.add(new Json()
                    .put("name", plain(one.name()))
                    .put("color", one.color().name().toLowerCase(Locale.ROOT))
                    .put("progress", (long) Math.round(one.progress() * 100))
                    .end());
        }
        for (Iterator<KeyedBossBar> all = player.getServer().getBossBars(); all.hasNext(); ) {
            boss(bosses, player, all.next());
        }
        if (Regions.FOLIA) {
            for (Entity one : Regions.near(player, BOSS_REACH, BOSS_REACH)) {
                if (one instanceof Wither wither) {
                    boss(bosses, player, wither.getBossBar());
                }
            }
        } else {
            for (Wither one : player.getWorld().getNearbyEntitiesByType(Wither.class, player.getLocation(), BOSS_REACH)) {
                boss(bosses, player, one.getBossBar());
            }
        }
        DragonBattle dragon = player.getWorld().getEnderDragonBattle();
        if (dragon != null) {
            boss(bosses, player, dragon.getBossBar());
        }
        out.raw("bosses", list(bosses));
        if (ear != null) {
            out.put("action", ear.action()).put("title", ear.title()).put("subtitle", ear.subtitle());
        }
        driver.tell(player.getUniqueId(), out);
        String screen = screen(player, own, driver.packs(player.getUniqueId()));
        if (screen != null) {
            out.raw("screen", screen);
        }
        return out.end();
    }

    private static void boss(List<String> bosses, Player player, org.bukkit.boss.BossBar bar) {
        if (bar == null || !bar.isVisible() || !bar.getPlayers().contains(player)) {
            return;
        }
        String name = bar.getTitle();
        bosses.add(new Json()
                .put("name", name == null ? "" : plain(LegacyComponentSerializer.legacySection().deserialize(name)))
                .put("color", bar.getColor().name().toLowerCase(Locale.ROOT))
                .put("progress", Math.round(bar.getProgress() * 100))
                .end());
    }

    private static String screen(Player player, PlayerInventory own, boolean pack) {
        InventoryView view = player.getOpenInventory();
        InventoryType type = view.getType();
        if (type == InventoryType.CRAFTING || type == InventoryType.CREATIVE) {
            return pack ? pack(player, own) : null;
        }
        Inventory top = view.getTopInventory();
        return new Json()
                .put("title", plain(view.title()))
                .put("kind", type.name().toLowerCase(Locale.ROOT))
                .raw("slots", items(top, 0, Math.min(top.getSize(), MOST_SLOTS)))
                .raw("own", items(own, HOTBAR, OWN))
                .raw("cursor", item(player.getItemOnCursor()))
                .end();
    }

    private static String pack(Player player, PlayerInventory own) {
        List<String> slots = new ArrayList<>();
        slots.add(item(own.getHelmet()));
        slots.add(item(own.getChestplate()));
        slots.add(item(own.getLeggings()));
        slots.add(item(own.getBoots()));
        slots.add(item(own.getItemInOffHand()));
        return new Json()
                .put("title", "")
                .put("kind", "inventory")
                .raw("slots", list(slots))
                .raw("own", items(own, HOTBAR, OWN))
                .raw("cursor", item(player.getItemOnCursor()))
                .end();
    }

    private static double attribute(Player player, String name, double otherwise) {
        Attribute found = Registry.ATTRIBUTE.get(NamespacedKey.minecraft(name));
        if (found == null) {
            found = Registry.ATTRIBUTE.get(NamespacedKey.minecraft("generic." + name));
        }
        AttributeInstance value = found == null ? null : player.getAttribute(found);
        return value == null ? otherwise : value.getValue();
    }

    private static String items(Inventory from, int start, int end) {
        List<String> all = new ArrayList<>();
        for (int slot = start; slot < end; slot++) {
            all.add(item(from.getItem(slot)));
        }
        return list(all);
    }

    private static String item(ItemStack stack) {
        if (stack == null || stack.isEmpty()) {
            return "null";
        }
        Json out = new Json().put("id", stack.getType().getKey().toString()).put("count", (long) stack.getAmount());
        if (stack.hasItemMeta()) {
            ItemMeta meta = stack.getItemMeta();
            if (meta instanceof Damageable worn && worn.hasDamage()) {
                int most = worn.hasMaxDamage() ? worn.getMaxDamage() : stack.getType().getMaxDurability();
                if (most > 0) {
                    out.put("left", Math.max(0, 100 - Math.round(worn.getDamage() * 100.0 / most)));
                }
            }
            if (meta.hasEnchants()) {
                out.put("glint", true);
            }
            Component name = meta.customName();
            if (name != null) {
                out.put("name", plain(name));
            }
        }
        return out.end();
    }

    private static String plain(Component text) {
        String whole = PlainTextComponentSerializer.plainText().serialize(text);
        return whole.length() > LONGEST_NAME ? whole.substring(0, LONGEST_NAME) : whole;
    }

    private static String list(List<String> all) {
        return "[" + String.join(",", all) + "]";
    }
}
