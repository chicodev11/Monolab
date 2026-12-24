package cc.mnlab.addon;

import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelOutboundHandlerAdapter;
import io.netty.channel.ChannelPipeline;
import io.netty.channel.ChannelPromise;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

final class BlockEars {
    interface Spot {
        void at(int x, int y, int z, Object state);
    }

    interface Reader {
        void read(Object packet, Spot spot) throws ReflectiveOperationException;
    }

    private static final String NAME = "monolab_blocks";
    private static final int DEEP = 3;

    private final LiveFeed feed;
    private final Reader reader;
    private final Map<UUID, Ear> ears = new HashMap<>();
    private volatile boolean deaf;

    BlockEars(LiveFeed feed, Reader reader) {
        this.feed = feed;
        this.reader = reader;
    }

    void tend(UUID player, String world, Supplier<Object> listener) {
        if (deaf) {
            return;
        }
        Ear ear = ears.get(player);
        if (ear != null && ear.channel.isActive()) {
            ear.world = world;
            return;
        }
        try {
            Channel channel = channelOf(listener.get());
            Ear fresh = new Ear(channel, world);
            ears.put(player, fresh);
            channel.eventLoop().execute(() -> {
                ChannelPipeline line = channel.pipeline();
                if (channel.isActive() && line.get("packet_handler") != null && line.get(NAME) == null) {
                    line.addBefore("packet_handler", NAME, fresh);
                }
            });
        } catch (ReflectiveOperationException | RuntimeException | LinkageError unknown) {
            quit(unknown);
        }
    }

    void keep(Set<UUID> players) {
        ears.entrySet().removeIf(one -> {
            if (players.contains(one.getKey())) {
                return false;
            }
            one.getValue().off();
            return true;
        });
    }

    private void quit(Throwable unknown) {
        deaf = true;
        feed.trouble("Only blocks players break or place can be shown live on this server version.", unknown);
    }

    private static Channel channelOf(Object listener) throws ReflectiveOperationException {
        Channel found = channelIn(listener, DEEP);
        if (found == null) {
            throw new NoSuchFieldException("channel");
        }
        return found;
    }

    private static Channel channelIn(Object from, int deep) throws ReflectiveOperationException {
        if (from == null) {
            return null;
        }
        for (Class<?> type = from.getClass(); type != null && type != Object.class; type = type.getSuperclass()) {
            for (Field one : type.getDeclaredFields()) {
                if (!Modifier.isStatic(one.getModifiers()) && one.getType() == Channel.class) {
                    one.setAccessible(true);
                    return (Channel) one.get(from);
                }
            }
        }
        if (deep <= 1) {
            return null;
        }
        for (Class<?> type = from.getClass(); type != null && type != Object.class; type = type.getSuperclass()) {
            for (Field one : type.getDeclaredFields()) {
                if (!Modifier.isStatic(one.getModifiers()) && holdsChannel(one.getType())) {
                    one.setAccessible(true);
                    Channel found = channelIn(one.get(from), deep - 1);
                    if (found != null) {
                        return found;
                    }
                }
            }
        }
        return null;
    }

    private static boolean holdsChannel(Class<?> type) {
        for (Class<?> at = type; at != null && at != Object.class; at = at.getSuperclass()) {
            if (at.isPrimitive() || at.isArray() || at.getName().startsWith("java.")) {
                return false;
            }
            for (Field one : at.getDeclaredFields()) {
                if (!Modifier.isStatic(one.getModifiers()) && one.getType() == Channel.class) {
                    return true;
                }
            }
        }
        return false;
    }

    private final class Ear extends ChannelOutboundHandlerAdapter {
        private final Channel channel;
        private volatile String world;

        Ear(Channel channel, String world) {
            this.channel = channel;
            this.world = world;
        }

        void off() {
            channel.eventLoop().execute(() -> {
                if (channel.pipeline().context(this) != null) {
                    channel.pipeline().remove(this);
                }
            });
        }

        @Override
        public void write(ChannelHandlerContext context, Object message, ChannelPromise promise) throws Exception {
            if (!deaf && feed.on()) {
                try {
                    reader.read(message, (x, y, z, state) -> feed.changed(world, x, y, z, state.toString()));
                } catch (ReflectiveOperationException | RuntimeException | LinkageError unknown) {
                    quit(unknown);
                }
            }
            super.write(context, message, promise);
        }
    }
}
