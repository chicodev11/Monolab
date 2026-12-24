package cc.mnlab.addon;

import com.destroystokyo.paper.event.profile.ProfileWhitelistVerifyEvent;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.command.UnknownCommandEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerKickEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.metadata.MetadataValue;
import org.bukkit.plugin.Plugin;

final class StudioMessages implements Listener {
    private final Supplier<List<Studio.Resource>> messages;

    private StudioMessages(Supplier<List<Studio.Resource>> messages) {
        this.messages = messages;
    }

    static void register(Plugin plugin, Supplier<List<Studio.Resource>> messages) {
        StudioMessages here = new StudioMessages(messages);
        Bukkit.getPluginManager().registerEvents(here, plugin);
        try {
            Bukkit.getPluginManager().registerEvents(new StudioLoginMessages(here), plugin);
        } catch (LinkageError older) {
            plugin.getLogger().fine("This Paper version can't change the full and banned messages.");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        Studio.Resource one = shown(player);
        String key = one != null && !player.hasPlayedBefore() && StudioText.has(one.data(), "firstJoin") ? "firstJoin" : "join";
        if (has(one, key)) {
            event.joinMessage(line(one, key, player, Map.of()));
            keepLogged(event.joinMessage(), player.getName() + " joined the game");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent event) {
        Player player = event.getPlayer();
        Studio.Resource one = shown(player);
        if (has(one, "leave")) {
            event.quitMessage(line(one, "leave", player, Map.of()));
            keepLogged(event.quitMessage(), player.getName() + " left the game");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDeath(PlayerDeathEvent event) {
        Component usual = event.deathMessage();
        Player player = event.getPlayer();
        Studio.Resource one = shown(player);
        if (usual == null || one == null) {
            return;
        }
        Player killer = player.getKiller();
        boolean byPlayer = killer != null && !killer.equals(player);
        String key = byPlayer && has(one, "deathByPlayer") ? "deathByPlayer" : "death";
        if (!has(one, key)) {
            return;
        }
        Map<String, String> extra = new HashMap<>();
        extra.put("message", StudioText.mini(usual));
        extra.put("killer", byPlayer ? StudioText.plain(killer.getName()) : "");
        event.deathMessage(line(one, key, player, extra));
        keepLogged(event.deathMessage(), plain(usual));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onAdvancement(PlayerAdvancementDoneEvent event) {
        Component usual = event.message();
        Player player = event.getPlayer();
        Studio.Resource one = shown(player);
        if (usual == null || !has(one, "advancement")) {
            return;
        }
        var display = event.getAdvancement().getDisplay();
        event.message(line(one, "advancement", player, Map.of(
                "message", StudioText.mini(usual),
                "advancement", display == null ? "" : StudioText.mini(display.title()))));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onKick(PlayerKickEvent event) {
        Player player = event.getPlayer();
        boolean banned = event.getCause() == PlayerKickEvent.Cause.BANNED || event.getCause() == PlayerKickEvent.Cause.IP_BANNED;
        Studio.Resource one = StudioText.pick(messages.get(), player);
        String key = banned ? "ban" : "kick";
        if (filled(one, key)) {
            event.reason(line(one, key, player, Map.of("reason", StudioText.mini(event.reason()))));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onWhitelist(ProfileWhitelistVerifyEvent event) {
        if (event.isWhitelistEnabled() && !event.isWhitelisted()) {
            Component next = refusal("whitelist", event.getPlayerProfile().getName(), event.kickMessage());
            if (next != null) {
                event.kickMessage(next);
            }
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onUnknown(UnknownCommandEvent event) {
        if (!(event.getSender() instanceof Player player) || event.message() == null) {
            return;
        }
        Studio.Resource one = StudioText.pick(messages.get(), player);
        if (has(one, "unknownCommand")) {
            event.message(line(one, "unknownCommand", player, Map.of("command", StudioText.plain(event.getCommandLine()))));
        }
    }

    Component refusal(String key, String name, Component usual) {
        Studio.Resource one = StudioText.pick(messages.get(), null);
        if (!filled(one, key)) {
            return null;
        }
        return line(one, key, null, Map.of(
                "player", name == null ? "" : StudioText.plain(name),
                "reason", usual == null ? "" : StudioText.mini(usual)));
    }

    private Studio.Resource shown(Player player) {
        boolean hidden = player.getMetadata("vanished").stream().anyMatch(MetadataValue::asBoolean);
        return hidden ? null : StudioText.pick(messages.get(), player);
    }

    private static boolean has(Studio.Resource one, String key) {
        return one != null && StudioText.has(one.data(), key);
    }

    private static boolean filled(Studio.Resource one, String key) {
        return has(one, key) && !StudioText.text(one.data(), key, "").isBlank();
    }

    private static Component line(Studio.Resource one, String key, Player player, Map<String, String> extra) {
        String text = StudioText.text(one.data(), key, "");
        return text.isBlank() ? null : StudioText.render(text, player, extra);
    }

    private static String plain(Component said) {
        return PlainTextComponentSerializer.plainText().serialize(said);
    }

    private static void keepLogged(Component said, String usual) {
        if (said == null || !plain(said).equals(usual)) {
            Bukkit.getLogger().info(usual);
        }
    }
}
