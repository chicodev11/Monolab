package cc.mnlab.addon;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import org.bukkit.entity.Player;

final class DrivePackets {
    private final Object line;
    private final Method send;
    private final Constructor<?> look;
    private final Constructor<?> push;
    private final Constructor<?> spot;
    private final int id;

    private DrivePackets(Player player) throws ReflectiveOperationException {
        Object handle = player.getClass().getMethod("getHandle").invoke(player);
        ClassLoader from = handle.getClass().getClassLoader();
        String game = "net.minecraft.network.protocol.game.";
        line = handle.getClass().getField("connection").get(handle);
        send = line.getClass().getMethod("send", from.loadClass("net.minecraft.network.protocol.Packet"));
        spot = from.loadClass("net.minecraft.world.phys.Vec3").getConstructor(double.class, double.class, double.class);
        push = from.loadClass(game + "ClientboundSetEntityMotionPacket").getConstructor(int.class, spot.getDeclaringClass());
        look = turner(from.loadClass(game + "ClientboundPlayerRotationPacket"));
        id = player.getEntityId();
    }

    static DrivePackets of(Player player) {
        try {
            return new DrivePackets(player);
        } catch (ReflectiveOperationException | LinkageError | RuntimeException older) {
            return null;
        }
    }

    private static Constructor<?> turner(Class<?> packet) throws NoSuchMethodException {
        for (Constructor<?> one : packet.getConstructors()) {
            int angles = 0;
            for (Parameter part : one.getParameters()) {
                angles += part.getType() == float.class ? 1 : 0;
            }
            if (angles == 2 && (one.getParameterCount() == 2 || one.getParameterCount() == 4)) {
                return one;
            }
        }
        throw new NoSuchMethodException(packet.getName());
    }

    void look(float yaw, float pitch) {
        tell(look, look.getParameterCount() == 2 ? new Object[] {yaw, pitch} : new Object[] {yaw, false, pitch, false});
    }

    void push(double[] to) {
        try {
            tell(push, id, spot.newInstance(to[0], to[1], to[2]));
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
