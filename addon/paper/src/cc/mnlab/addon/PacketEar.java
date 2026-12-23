package cc.mnlab.addon;

import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelOutboundHandlerAdapter;
import io.netty.channel.ChannelPipeline;
import io.netty.channel.ChannelPromise;
import java.lang.reflect.Field;
import java.util.UUID;
import org.bukkit.entity.Player;

final class PacketEar extends ChannelOutboundHandlerAdapter {
    private static final String NAME = "monolab_ear";
    private static final long ACTION_MS = 3_000;
    private static final long TITLE_MS = 5_000;
    private static final int LONGEST = 200;

    private record Said(String text, long until) {
        String now() {
            return System.currentTimeMillis() < until ? text : null;
        }
    }

    private static final Said NOTHING = new Said(null, 0);

    private final LiveFeed feed;
    private final UUID player;
    private final Channel channel;
    private volatile Said action = NOTHING;
    private volatile Said title = NOTHING;
    private volatile Said subtitle = NOTHING;
    private volatile String nextSubtitle;

    private PacketEar(LiveFeed feed, UUID player, Channel channel) {
        this.feed = feed;
        this.player = player;
        this.channel = channel;
    }

    static PacketEar on(LiveFeed feed, Player player) throws ReflectiveOperationException {
        Object handle = player.getClass().getMethod("getHandle").invoke(player);
        Object listener = field(handle, "connection");
        Object connection = field(listener, "connection");
        if (!(field(connection, "channel") instanceof Channel channel)) {
            throw new NoSuchFieldException("channel");
        }
        PacketEar ear = new PacketEar(feed, player.getUniqueId(), channel);
        channel.eventLoop().execute(() -> {
            ChannelPipeline line = channel.pipeline();
            if (channel.isActive() && line.get("packet_handler") != null && line.get(NAME) == null) {
                line.addBefore("packet_handler", NAME, ear);
            }
        });
        return ear;
    }

    void off() {
        channel.eventLoop().execute(() -> {
            if (channel.pipeline().context(this) != null) {
                channel.pipeline().remove(this);
            }
        });
    }

    boolean open() {
        return channel.isActive();
    }

    String action() {
        return action.now();
    }

    String title() {
        return title.now();
    }

    String subtitle() {
        return subtitle.now();
    }

    @Override
    public void write(ChannelHandlerContext context, Object message, ChannelPromise promise) throws Exception {
        try {
            hear(message);
        } catch (ReflectiveOperationException | RuntimeException unknown) {
            feed.trouble("Some sounds or titles can't be shown in the first-person view on this server version.", unknown);
        }
        super.write(context, message, promise);
    }

    private void hear(Object packet) throws ReflectiveOperationException {
        switch (packet.getClass().getSimpleName()) {
            case "ClientboundBundlePacket" -> {
                if (call(packet, "subPackets") instanceof Iterable<?> all) {
                    for (Object one : all) {
                        hear(one);
                    }
                }
            }
            case "ClientboundSoundPacket" -> sound(
                    packet, new double[] {number(packet, "getX"), number(packet, "getY"), number(packet, "getZ")}, null);
            case "ClientboundSoundEntityPacket" -> sound(packet, null, (int) number(packet, "getId"));
            case "ClientboundSetActionBarTextPacket" -> action = said(call(packet, "text"), ACTION_MS);
            case "ClientboundSystemChatPacket" -> {
                if (Boolean.TRUE.equals(call(packet, "overlay"))) {
                    action = said(call(packet, "content"), ACTION_MS);
                }
            }
            case "ClientboundSetSubtitleTextPacket" -> {
                Said next = said(call(packet, "text"), TITLE_MS);
                nextSubtitle = next.text();
                if (title.now() != null) {
                    subtitle = next;
                }
            }
            case "ClientboundSetTitleTextPacket" -> {
                title = said(call(packet, "text"), TITLE_MS);
                subtitle = new Said(nextSubtitle, title.until());
            }
            case "ClientboundClearTitlesPacket" -> {
                title = NOTHING;
                subtitle = NOTHING;
                nextSubtitle = null;
            }
            default -> {}
        }
    }

    private void sound(Object packet, double[] spot, Integer entity) throws ReflectiveOperationException {
        Object event = call(call(packet, "getSound"), "value");
        Object id;
        try {
            id = call(event, "location");
        } catch (NoSuchMethodException older) {
            id = call(event, "getLocation");
        }
        feed.sound(player, id.toString(), number(packet, "getVolume"), number(packet, "getPitch"), spot, entity);
    }

    private static Said said(Object text, long time) throws ReflectiveOperationException {
        if (text == null) {
            return NOTHING;
        }
        String plain = String.valueOf(call(text, "getString"));
        return new Said(plain.length() > LONGEST ? plain.substring(0, LONGEST) : plain, System.currentTimeMillis() + time);
    }

    private static double number(Object on, String name) throws ReflectiveOperationException {
        return ((Number) call(on, name)).doubleValue();
    }

    private static Object call(Object on, String name) throws ReflectiveOperationException {
        java.lang.reflect.Method method = on.getClass().getMethod(name);
        method.setAccessible(true);
        return method.invoke(on);
    }

    private static Object field(Object on, String name) throws ReflectiveOperationException {
        for (Class<?> type = on.getClass(); type != null; type = type.getSuperclass()) {
            for (Field one : type.getDeclaredFields()) {
                if (one.getName().equals(name)) {
                    one.setAccessible(true);
                    return one.get(on);
                }
            }
        }
        throw new NoSuchFieldException(name);
    }
}
