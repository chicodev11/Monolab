package cc.mnlab.addon;

import com.destroystokyo.paper.profile.PlayerProfile;
import io.papermc.paper.connection.PlayerConfigurationConnection;
import io.papermc.paper.connection.PlayerLoginConnection;
import io.papermc.paper.event.connection.PlayerConnectionValidateLoginEvent;
import io.papermc.paper.event.player.PlayerServerFullCheckEvent;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.TranslatableComponent;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;

final class StudioLoginMessages implements Listener {
    private final StudioMessages messages;

    StudioLoginMessages(StudioMessages messages) {
        this.messages = messages;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onFull(PlayerServerFullCheckEvent event) {
        if (event.isAllowed()) {
            return;
        }
        Component next = messages.refusal("full", event.getPlayerProfile().getName(), event.kickMessage());
        if (next != null) {
            event.deny(next);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onBanned(PlayerConnectionValidateLoginEvent event) {
        if (event.isAllowed() || !(event.getKickMessage() instanceof TranslatableComponent said)
                || !said.key().startsWith("multiplayer.disconnect.banned")) {
            return;
        }
        Component reason = said.arguments().isEmpty() ? said : said.arguments().getFirst().asComponent();
        Component next = messages.refusal("ban", nameOf(event), reason);
        if (next != null) {
            event.kickMessage(next);
        }
    }

    private static String nameOf(PlayerConnectionValidateLoginEvent event) {
        PlayerProfile profile = null;
        if (event.getConnection() instanceof PlayerLoginConnection login) {
            profile = login.getAuthenticatedProfile();
        } else if (event.getConnection() instanceof PlayerConfigurationConnection setup) {
            profile = setup.getProfile();
        }
        return profile == null ? null : profile.getName();
    }
}
