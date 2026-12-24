package cc.mnlab.addon;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import org.bukkit.entity.Player;

final class BlockPackets {
    private static final Map<Class<?>, String> NAMES = new ConcurrentHashMap<>();
    private static final Map<String, Method> METHODS = new ConcurrentHashMap<>();

    private BlockPackets() {}

    static Object listenerOf(Player player) {
        try {
            Object handle = player.getClass().getMethod("getHandle").invoke(player);
            Field field = handle.getClass().getField("connection");
            return field.get(handle);
        } catch (ReflectiveOperationException unknown) {
            throw new IllegalStateException(unknown);
        }
    }

    static void read(Object packet, BlockEars.Spot spot) throws ReflectiveOperationException {
        switch (NAMES.computeIfAbsent(packet.getClass(), Class::getSimpleName)) {
            case "ClientboundBlockUpdatePacket" -> put(call(packet, "getPos"), call(packet, "getBlockState"), spot);
            case "ClientboundSectionBlocksUpdatePacket" -> {
                BiConsumer<Object, Object> each = (at, state) -> {
                    try {
                        put(at, state, spot);
                    } catch (ReflectiveOperationException unknown) {
                        throw new IllegalStateException(unknown);
                    }
                };
                method(packet, "runUpdates", BiConsumer.class).invoke(packet, each);
            }
            default -> {}
        }
    }

    private static void put(Object at, Object state, BlockEars.Spot spot) throws ReflectiveOperationException {
        spot.at((int) call(at, "getX"), (int) call(at, "getY"), (int) call(at, "getZ"), state);
    }

    private static Object call(Object on, String name) throws ReflectiveOperationException {
        return method(on, name).invoke(on);
    }

    private static Method method(Object on, String name, Class<?>... takes) throws ReflectiveOperationException {
        String key = on.getClass().getName() + '#' + name;
        Method known = METHODS.get(key);
        if (known == null) {
            known = on.getClass().getMethod(name, takes);
            METHODS.put(key, known);
        }
        return known;
    }
}
