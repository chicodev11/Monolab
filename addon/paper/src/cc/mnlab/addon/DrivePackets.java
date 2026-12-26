package cc.mnlab.addon;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.lang.reflect.Type;
import java.util.List;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.entity.Player;

final class DrivePackets {
    private static final double FAR_UP = 1_000_000;

    private final Object line;
    private final Method send;
    private final Constructor<?> look;
    private final Constructor<?> shove;
    private final Object[] filling;
    private final int[] slots;
    private final Constructor<?> spot;

    private DrivePackets(Player player) throws ReflectiveOperationException {
        Object handle = player.getClass().getMethod("getHandle").invoke(player);
        ClassLoader from = handle.getClass().getClassLoader();
        String game = "net.minecraft.network.protocol.game.";
        line = handle.getClass().getField("connection").get(handle);
        send = line.getClass().getMethod("send", from.loadClass("net.minecraft.network.protocol.Packet"));
        spot = from.loadClass("net.minecraft.world.phys.Vec3").getConstructor(double.class, double.class, double.class);
        look = turner(from, game + "ClientboundPlayerRotationPacket");
        Constructor<?> push = pusher(from, game + "ClientboundAddEntityMotionPacket");
        if (push != null) {
            shove = push;
            filling = new Object[] {player.getEntityId(), null};
            slots = new int[] {1, 0};
            return;
        }
        shove = from.loadClass(game + "ClientboundExplodePacket").getConstructors()[0];
        Type[] kinds = shove.getGenericParameterTypes();
        Class<?>[] parts = shove.getParameterTypes();
        filling = new Object[parts.length];
        slots = new int[] {-1, 0};
        Location at = player.getLocation();
        double[] middle = {at.getX(), FAR_UP, at.getZ()};
        int doubles = 0;
        boolean placed = false;
        for (int part = 0; part < parts.length; part++) {
            Class<?> type = parts[part];
            if (type == double.class) {
                filling[part] = middle[doubles++];
                placed = true;
            } else if (type == spot.getDeclaringClass() && !placed) {
                filling[part] = spot.newInstance(middle[0], middle[1], middle[2]);
                placed = true;
            } else if (type == Optional.class && !kinds[part].getTypeName().contains("Vec3")) {
                filling[part] = Optional.empty();
            } else if (type == spot.getDeclaringClass() || type == Optional.class) {
                slots[0] = part;
                slots[1] = type == Optional.class ? 1 : 0;
            } else if (type == float.class) {
                filling[part] = 0f;
            } else if (type == int.class) {
                filling[part] = 0;
            } else if (type == boolean.class) {
                filling[part] = false;
            } else if (type == List.class) {
                filling[part] = List.of();
            } else if (type.isEnum()) {
                filling[part] = PlayerDriver.constant(type, "KEEP");
            } else if (type.getSimpleName().equals("ParticleOptions")) {
                filling[part] = PlayerDriver.constant(from.loadClass("net.minecraft.core.particles.ParticleTypes"), "SMOKE");
            } else if (type.getSimpleName().equals("Holder")) {
                filling[part] = type.getMethod("direct", Object.class).invoke(null, PlayerDriver.constant(from.loadClass("net.minecraft.sounds.SoundEvents"), "EMPTY"));
            } else {
                filling[part] = type.getMethod("of").invoke(null);
            }
        }
        if (slots[0] < 0) {
            throw new NoSuchMethodException("knockback");
        }
    }

    static DrivePackets of(Player player) {
        try {
            return new DrivePackets(player);
        } catch (ReflectiveOperationException | LinkageError | RuntimeException older) {
            return null;
        }
    }

    private static Constructor<?> pusher(ClassLoader from, String name) {
        try {
            for (Constructor<?> one : from.loadClass(name).getConstructors()) {
                Class<?>[] parts = one.getParameterTypes();
                if (parts.length == 2 && parts[0] == int.class && parts[1].getSimpleName().equals("Vec3")) {
                    return one;
                }
            }
        } catch (ClassNotFoundException older) {
            return null;
        }
        return null;
    }

    private static Constructor<?> turner(ClassLoader from, String name) {
        Class<?> packet;
        try {
            packet = from.loadClass(name);
        } catch (ClassNotFoundException older) {
            return null;
        }
        for (Constructor<?> one : packet.getConstructors()) {
            int angles = 0;
            for (Parameter part : one.getParameters()) {
                angles += part.getType() == float.class ? 1 : 0;
            }
            if (angles == 2 && (one.getParameterCount() == 2 || one.getParameterCount() == 4)) {
                return one;
            }
        }
        return null;
    }

    boolean turns() {
        return look != null;
    }

    void look(float yaw, float pitch) {
        tell(look, look.getParameterCount() == 2 ? new Object[] {yaw, pitch} : new Object[] {yaw, false, pitch, false});
    }

    void shove(double[] by) {
        try {
            Object[] parts = filling.clone();
            Object force = spot.newInstance(by[0], by[1], by[2]);
            parts[slots[0]] = slots[1] == 1 ? Optional.of(force) : force;
            tell(shove, parts);
        } catch (ReflectiveOperationException broken) {
            throw new IllegalStateException(broken);
        }
    }

    private void tell(Constructor<?> packet, Object... parts) {
        try {
            send.invoke(line, packet.newInstance(parts));
        } catch (ReflectiveOperationException broken) {
            throw new IllegalStateException(broken);
        }
    }
}
