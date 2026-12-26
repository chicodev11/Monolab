package cc.mnlab.addon;

import io.netty.buffer.ByteBuf;
import io.netty.channel.Channel;
import io.netty.channel.ChannelDuplexHandler;
import io.netty.channel.ChannelFuture;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.channel.ChannelPromise;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;

final class NetMeter {
    private static final String NAME = "monolab_net";
    private static final int TRIES = 60;

    record Who(String name, Object listener, long ping) {}

    private record Line(Object listener, Channel channel, Counter counter) {}

    private final class Counter extends ChannelDuplexHandler {
        private volatile long in;
        private volatile long out;

        @Override
        public void channelRead(ChannelHandlerContext context, Object message) throws Exception {
            if (message instanceof ByteBuf bytes) {
                int size = bytes.readableBytes();
                in = in + size;
                book.received(size);
            }
            context.fireChannelRead(message);
        }

        @Override
        public void write(ChannelHandlerContext context, Object message, ChannelPromise promise) throws Exception {
            if (message instanceof ByteBuf bytes) {
                int size = bytes.readableBytes();
                out = out + size;
                book.sent(size);
            }
            context.write(message, promise);
        }

        @Override
        public void channelInactive(ChannelHandlerContext context) throws Exception {
            open.remove(context.channel());
            context.fireChannelInactive();
        }
    }

    private final class Door extends ChannelInboundHandlerAdapter {
        @Override
        public void channelRead(ChannelHandlerContext context, Object message) throws Exception {
            boolean welcome = true;
            if (message instanceof Channel child) {
                try {
                    welcome = arrive(child);
                } catch (RuntimeException | LinkageError skipped) {
                    welcome = true;
                }
                if (!welcome) {
                    child.unsafe().closeForcibly();
                    return;
                }
            }
            context.fireChannelRead(message);
        }
    }

    private final Callable<Object> connection;
    private final RelayPeers peers;
    private final BiConsumer<String, Throwable> warn;
    private final NetBook book = new NetBook();
    private final Set<Channel> open = ConcurrentHashMap.newKeySet();
    private final List<Channel> doors = new ArrayList<>();
    private final Map<String, Line> lines = new HashMap<>();
    private final Path bans = Path.of("banned-ips.json");
    private FileTime bansRead;
    private int tries;
    private boolean broken;

    NetMeter(Callable<Object> connection, RelayPeers peers, BiConsumer<String, Throwable> warn) {
        this.connection = connection;
        this.peers = peers;
        this.warn = warn;
        for (Object one : listIn(Path.of("usercache.json"))) {
            if (one instanceof Map<?, ?> row && row.get("name") instanceof String name) {
                book.knows(name);
            }
        }
    }

    private static List<?> listIn(Path file) {
        try {
            return MiniJson.parse(Files.readString(file)) instanceof List<?> rows ? rows : List.of();
        } catch (IOException | RuntimeException missing) {
            return List.of();
        }
    }

    private boolean arrive(Channel child) {
        boolean welcome = book.open(addressOf(child), System.currentTimeMillis());
        if (welcome) {
            count(child);
        }
        return welcome;
    }

    private Counter count(Channel channel) {
        if (channel.pipeline().get(NAME) instanceof Counter old) {
            return old;
        }
        Counter fresh = new Counter();
        channel.pipeline().addFirst(NAME, fresh);
        open.add(channel);
        return fresh;
    }

    private String addressOf(Channel channel) {
        if (!(channel.remoteAddress() instanceof InetSocketAddress from) || from.getAddress() == null) {
            return "";
        }
        String ip = from.getAddress().getHostAddress();
        int scope = ip.indexOf('%');
        ip = scope < 0 ? ip : ip.substring(0, scope);
        String real = peers == null ? null : peers.realAddress(ip);
        return real == null ? ip : real;
    }

    private void knock() throws Exception {
        Object listener = connection.call();
        if (listener == null) {
            return;
        }
        for (Class<?> type = listener.getClass(); type != null && type != Object.class; type = type.getSuperclass()) {
            for (Field one : type.getDeclaredFields()) {
                if (Modifier.isStatic(one.getModifiers()) || !List.class.isAssignableFrom(one.getType())) {
                    continue;
                }
                one.setAccessible(true);
                if (!(one.get(listener) instanceof List<?> found)) {
                    continue;
                }
                synchronized (found) {
                    for (Object each : found) {
                        if (each instanceof ChannelFuture future) {
                            Channel door = future.channel();
                            if (door.pipeline().get(NAME) == null) {
                                door.pipeline().addFirst(NAME, new Door());
                            }
                            doors.add(door);
                        }
                    }
                }
            }
        }
    }

    private void readBans() {
        try {
            FileTime now = Files.getLastModifiedTime(bans);
            if (now.equals(bansRead)) {
                return;
            }
            Set<String> all = new HashSet<>();
            for (Object one : listIn(bans)) {
                if (one instanceof Map<?, ?> row && row.get("ip") instanceof String ip) {
                    all.add(ip);
                }
            }
            book.banned(all);
            bansRead = now;
        } catch (IOException missing) {
            book.banned(Set.of());
        }
    }

    private Line lineOf(Who who) throws ReflectiveOperationException {
        Line old = lines.get(who.name());
        if (old != null && old.listener() == who.listener()) {
            return old;
        }
        Channel channel = BlockEars.channelOf(who.listener());
        Line fresh = new Line(who.listener(), channel, count(channel));
        lines.put(who.name(), fresh);
        return fresh;
    }

    String second(List<Who> people) {
        if (broken) {
            return null;
        }
        try {
            if (doors.isEmpty()) {
                knock();
                if (doors.isEmpty()) {
                    if (++tries >= TRIES) {
                        broken = true;
                        warn.accept("Couldn't find the server's port to measure the network; skipping it.", null);
                    }
                    return null;
                }
            }
            readBans();
            List<NetBook.Row> rows = new ArrayList<>();
            Set<String> names = new HashSet<>();
            for (Who who : people) {
                try {
                    Line line = lineOf(who);
                    names.add(who.name());
                    rows.add(new NetBook.Row(who.name(), addressOf(line.channel()), who.ping(), line.counter().in, line.counter().out));
                } catch (ReflectiveOperationException | RuntimeException unreal) {
                    lines.remove(who.name());
                }
            }
            lines.keySet().retainAll(names);
            return book.second(System.currentTimeMillis(), rows);
        } catch (Exception | LinkageError trouble) {
            broken = true;
            warn.accept("Couldn't measure the network; skipping it.", trouble);
            return null;
        }
    }

    void stop() {
        broken = true;
        List<Channel> all = new ArrayList<>(doors);
        all.addAll(open);
        for (Channel one : all) {
            try {
                if (one.pipeline().get(NAME) != null) {
                    one.pipeline().remove(NAME);
                }
            } catch (NoSuchElementException gone) {
            }
        }
        doors.clear();
        open.clear();
        lines.clear();
    }
}
