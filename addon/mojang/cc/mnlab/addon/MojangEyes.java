package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.WeakHashMap;
import java.util.concurrent.ConcurrentHashMap;
import net.minecraft.core.BlockPos;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.sounds.SoundEvent;
import net.minecraft.world.effect.MobEffectInstance;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.SoundType;
import net.minecraft.world.level.block.state.BlockState;

final class MojangEyes {
    private static final int HOTBAR = 9;
    private static final int OWN = 36;
    private static final int MOST_SLOTS = 54;
    private static final int LONGEST_NAME = 80;
    private static final double STEP = 1.67;
    private static final double HEARD = 16;

    private static final class Watched {
        private MojangEar ear;
        private ServerLevel level;
        private double x;
        private double z;
        private double walked;
    }

    private final LiveFeed feed;
    private final MojangDriver driver;
    private final Map<UUID, Watched> watched = new HashMap<>();
    private final Map<UUID, String> titles = new ConcurrentHashMap<>();
    private final Set<ServerBossEvent> bars = Collections.synchronizedSet(Collections.newSetFromMap(new WeakHashMap<>()));

    MojangEyes(LiveFeed feed, MojangDriver driver) {
        this.feed = feed;
        this.driver = driver;
    }

    void titled(ServerPlayer player, Component title) {
        titles.put(player.getUUID(), plain(title));
    }

    void bar(ServerBossEvent bar) {
        bars.add(bar);
    }

    void tick(MinecraftServer server) {
        Set<UUID> wanted = feed.eyes();
        watched.entrySet().removeIf(one -> {
            boolean gone = !wanted.contains(one.getKey()) || server.getPlayerList().getPlayer(one.getKey()) == null;
            if (gone && one.getValue().ear != null) {
                one.getValue().ear.off();
            }
            return gone;
        });
        for (UUID uuid : wanted) {
            ServerPlayer player = server.getPlayerList().getPlayer(uuid);
            if (player != null) {
                Watched one = watched.computeIfAbsent(uuid, key -> new Watched());
                listen(player, one);
                steps(player, one);
            }
        }
    }

    void stop() {
        watched.values().stream().filter(one -> one.ear != null).forEach(one -> one.ear.off());
        watched.clear();
        titles.clear();
        bars.clear();
    }

    private void listen(ServerPlayer player, Watched one) {
        if (one.ear == null || !one.ear.open()) {
            try {
                one.ear = MojangEar.on(feed, player);
            } catch (ReflectiveOperationException | RuntimeException | LinkageError unknown) {
                feed.trouble("Sounds and titles can't be shown in the first-person view on this server version.", unknown);
            }
        }
    }

    private void steps(ServerPlayer player, Watched one) {
        ServerLevel level = Bridge.levelOf(player);
        boolean same = one.level == level;
        double moved = Math.hypot(player.getX() - one.x, player.getZ() - one.z);
        one.level = level;
        one.x = player.getX();
        one.z = player.getZ();
        if (!same || player.isShiftKeyDown() || player.getAbilities().flying || !player.onGround()) {
            return;
        }
        one.walked += moved > 4 ? 0 : moved;
        if (one.walked < STEP) {
            return;
        }
        one.walked %= STEP;
        BlockState under = level.getBlockState(BlockPos.containing(player.getX(), player.getY() - 0.2, player.getZ()));
        if (!under.isAir()) {
            SoundType type = under.getSoundType();
            hear(player, type.getStepSound(), type.getVolume() * 0.15, type.getPitch(), player.getX(), player.getY(), player.getZ());
        }
    }

    void touched(ServerPlayer who, ServerLevel level, BlockPos at, BlockState state, boolean broke) {
        if (feed.eyes().isEmpty()) {
            return;
        }
        SoundType type = state.getSoundType();
        double x = at.getX() + 0.5, y = at.getY() + 0.5, z = at.getZ() + 0.5;
        for (UUID uuid : feed.eyes()) {
            ServerPlayer near = level.getServer().getPlayerList().getPlayer(uuid);
            if (near != null && (broke ? Bridge.levelOf(near) == level && near.distanceToSqr(x, y, z) < HEARD * HEARD : near == who)) {
                hear(near, broke ? type.getBreakSound() : type.getPlaceSound(), (type.getVolume() + 1) / 2, type.getPitch() * 0.8, x, y, z);
            }
        }
    }

    private void hear(ServerPlayer player, SoundEvent sound, double volume, double pitch, double x, double y, double z) {
        feed.sound(player.getUUID(), Bridge.soundId(sound), volume, pitch, new double[] {x, y, z}, null);
    }

    String view(ServerPlayer player) {
        Inventory own = player.getInventory();
        Json out = new Json()
                .put("uuid", player.getUUID().toString())
                .put("mode", player.gameMode.getGameModeForPlayer().getName())
                .put("health", (double) player.getHealth())
                .put("maxHealth", (double) player.getMaxHealth())
                .put("absorption", (double) player.getAbsorptionAmount())
                .put("food", (long) player.getFoodData().getFoodLevel())
                .put("armor", (double) player.getArmorValue())
                .put("air", (long) player.getAirSupply())
                .put("maxAir", (long) player.getMaxAirSupply())
                .put("level", (long) player.experienceLevel)
                .put("xp", (long) Math.round(player.experienceProgress * 100))
                .put("selected", (long) Bridge.selected(own))
                .raw("slots", items(own, 0, HOTBAR))
                .raw("offhand", item(player.getOffhandItem()));
        List<String> effects = new ArrayList<>();
        for (MobEffectInstance one : player.getActiveEffects()) {
            if (one.showIcon()) {
                effects.add(new Json()
                        .put("id", one.getEffect().getRegisteredName())
                        .put("level", (long) one.getAmplifier() + 1)
                        .put("seconds", one.isInfiniteDuration() ? -1L : one.getDuration() / 20)
                        .end());
            }
        }
        out.raw("effects", list(effects));
        List<String> bosses = new ArrayList<>();
        synchronized (bars) {
            for (ServerBossEvent one : bars) {
                if (one.isVisible() && one.getPlayers().contains(player)) {
                    bosses.add(new Json()
                            .put("name", plain(one.getName()))
                            .put("color", one.getColor().name().toLowerCase(Locale.ROOT))
                            .put("progress", (long) Math.round(one.getProgress() * 100))
                            .end());
                }
            }
        }
        out.raw("bosses", list(bosses));
        Watched one = watched.get(player.getUUID());
        if (one != null && one.ear != null) {
            one.ear.tell(out);
        }
        driver.tell(player.getUUID(), out);
        if (player.containerMenu != player.inventoryMenu) {
            out.raw("screen", screen(player, own));
        } else if (driver.packs(player.getUUID())) {
            out.raw("screen", pack(player, own));
        }
        return out.end();
    }

    private static String pack(ServerPlayer player, Inventory own) {
        List<String> slots = new ArrayList<>();
        for (int at : DriveHands.PACK) {
            slots.add(item(player.inventoryMenu.slots.get(at).getItem()));
        }
        return new Json()
                .put("title", "")
                .put("kind", "inventory")
                .raw("slots", list(slots))
                .raw("own", items(own, HOTBAR, OWN))
                .raw("cursor", item(player.inventoryMenu.getCarried()))
                .end();
    }

    private String screen(ServerPlayer player, Inventory own) {
        AbstractContainerMenu menu = player.containerMenu;
        List<String> slots = new ArrayList<>();
        for (Slot slot : menu.slots) {
            if (slot.container != own && slots.size() < MOST_SLOTS) {
                slots.add(item(slot.getItem()));
            }
        }
        return new Json()
                .put("title", titles.getOrDefault(player.getUUID(), ""))
                .put("kind", kind(menu))
                .raw("slots", list(slots))
                .raw("own", items(own, HOTBAR, OWN))
                .raw("cursor", item(menu.getCarried()))
                .end();
    }

    private static String kind(AbstractContainerMenu menu) {
        try {
            String name = String.valueOf(BuiltInRegistries.MENU.getKey(menu.getType()));
            return name.startsWith("minecraft:generic_9x") ? "chest" : name.substring(name.indexOf(':') + 1);
        } catch (UnsupportedOperationException unnamed) {
            return "menu";
        }
    }

    private static String items(Inventory from, int start, int end) {
        List<String> all = new ArrayList<>();
        for (int slot = start; slot < end; slot++) {
            all.add(item(from.getItem(slot)));
        }
        return list(all);
    }

    private static String item(ItemStack stack) {
        if (stack.isEmpty()) {
            return "null";
        }
        Json out = new Json().put("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString()).put("count", (long) stack.getCount());
        if (stack.getMaxDamage() > 0 && stack.getDamageValue() > 0) {
            out.put("left", Math.max(0, 100 - Math.round(stack.getDamageValue() * 100.0 / stack.getMaxDamage())));
        }
        if (stack.isEnchanted()) {
            out.put("glint", true);
        }
        Component name = stack.get(DataComponents.CUSTOM_NAME);
        if (name != null) {
            out.put("name", plain(name));
        }
        return out.end();
    }

    private static String plain(Component text) {
        String whole = text == null ? "" : text.getString();
        return whole.length() > LONGEST_NAME ? whole.substring(0, LONGEST_NAME) : whole;
    }

    private static String list(List<String> all) {
        return "[" + String.join(",", all) + "]";
    }
}
