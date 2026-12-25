package cc.mnlab.addon;

import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelOutboundHandlerAdapter;
import io.netty.channel.ChannelPipeline;
import io.netty.channel.ChannelPromise;
import java.util.UUID;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.game.ClientboundBundlePacket;
import net.minecraft.network.protocol.game.ClientboundClearTitlesPacket;
import net.minecraft.network.protocol.game.ClientboundSetActionBarTextPacket;
import net.minecraft.network.protocol.game.ClientboundSetSubtitleTextPacket;
import net.minecraft.network.protocol.game.ClientboundSetTitleTextPacket;
import net.minecraft.network.protocol.game.ClientboundSoundEntityPacket;
import net.minecraft.network.protocol.game.ClientboundSoundPacket;
import net.minecraft.network.protocol.game.ClientboundSystemChatPacket;
import net.minecraft.server.level.ServerPlayer;

final class MojangEar extends ChannelOutboundHandlerAdapter {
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

    private MojangEar(LiveFeed feed, UUID player, Channel channel) {
        this.feed = feed;
        this.player = player;
        this.channel = channel;
    }

    static MojangEar on(LiveFeed feed, ServerPlayer player) throws ReflectiveOperationException {
        Channel channel = BlockEars.channelOf(player.connection);
        MojangEar ear = new MojangEar(feed, player.getUUID(), channel);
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

    void tell(Json out) {
        out.put("action", action.now()).put("title", title.now()).put("subtitle", subtitle.now());
    }

    @Override
    public void write(ChannelHandlerContext context, Object message, ChannelPromise promise) throws Exception {
        try {
            hear(message);
        } catch (RuntimeException | LinkageError unknown) {
            feed.trouble("Some sounds or titles can't be shown in the first-person view on this server version.", unknown);
        }
        super.write(context, message, promise);
    }

    private void hear(Object packet) {
        if (packet instanceof ClientboundBundlePacket all) {
            all.subPackets().forEach(this::hear);
        } else if (packet instanceof ClientboundSoundPacket one) {
            feed.sound(player, Bridge.soundId(one.getSound().value()), one.getVolume(), one.getPitch(), new double[] {one.getX(), one.getY(), one.getZ()}, null);
        } else if (packet instanceof ClientboundSoundEntityPacket one) {
            feed.sound(player, Bridge.soundId(one.getSound().value()), one.getVolume(), one.getPitch(), null, one.getId());
        } else if (packet instanceof ClientboundSetActionBarTextPacket one) {
            action = said(one.text(), ACTION_MS);
        } else if (packet instanceof ClientboundSystemChatPacket one) {
            if (one.overlay()) {
                action = said(one.content(), ACTION_MS);
            }
        } else if (packet instanceof ClientboundSetSubtitleTextPacket one) {
            Said next = said(one.text(), TITLE_MS);
            nextSubtitle = next.text();
            if (title.now() != null) {
                subtitle = next;
            }
        } else if (packet instanceof ClientboundSetTitleTextPacket one) {
            title = said(one.text(), TITLE_MS);
            subtitle = new Said(nextSubtitle, title.until());
        } else if (packet instanceof ClientboundClearTitlesPacket) {
            title = NOTHING;
            subtitle = NOTHING;
            nextSubtitle = null;
        }
    }

    private static Said said(Component text, long time) {
        if (text == null) {
            return NOTHING;
        }
        String plain = text.getString();
        return new Said(plain.length() > LONGEST ? plain.substring(0, LONGEST) : plain, System.currentTimeMillis() + time);
    }
}
