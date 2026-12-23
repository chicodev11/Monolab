package cc.mnlab.addon;

import com.destroystokyo.paper.event.player.PlayerHandshakeEvent;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;

final class RelayAddress implements Listener {
    private final RelayPeers peers;

    RelayAddress(RelayPeers peers) {
        this.peers = peers;
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void onHandshake(PlayerHandshakeEvent event) {
        if (!event.isCancelled()) return;
        String real = peers.realAddress(event.getOriginalSocketAddressHostname());
        if (real == null) return;
        event.setServerHostname(event.getOriginalHandshake());
        event.setSocketAddressHostname(real);
        event.setCancelled(false);
    }
}
