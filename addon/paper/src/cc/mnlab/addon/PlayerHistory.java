package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.UUID;
import java.util.function.BiConsumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerKickEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.Plugin;

final class PlayerHistory implements Listener {
    private final Plugin plugin;
    private final PlayerBook book;

    PlayerHistory(Plugin plugin, Path folder, BiConsumer<String, Throwable> warn) {
        this.plugin = plugin;
        this.book = new PlayerBook(folder, warn);
    }

    void register(StudioActions actions) {
        actions.action("history", (step, run) -> {
            Player player = run.player();
            if (player == null) {
                return;
            }
            String entry = StudioText.text(step, "entry", "note").trim();
            String kind = entry.matches("[a-z0-9_.-]{1,32}") ? entry : "note";
            book.note(player.getUniqueId(), kind, actions.plain(StudioText.text(step, "text", ""), run));
        });
        for (Player player : Bukkit.getOnlinePlayers()) {
            book.begin(player.getUniqueId(), player.getName(), player.getWorld().getName(), false);
        }
    }

    private static String plain(Component component) {
        return component == null ? "" : PlainTextComponentSerializer.plainText().serialize(component);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        boolean first = !player.hasPlayedBefore();
        book.begin(player.getUniqueId(), player.getName(), player.getWorld().getName(), true);
        if (first) {
            book.note(player.getUniqueId(), "first_join", "");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent event) {
        Player player = event.getPlayer();
        UUID id = player.getUniqueId();
        book.quit(id);
        Bukkit.getAsyncScheduler().runNow(plugin, task -> book.close(id));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(PlayerDeathEvent event) {
        book.note(event.getPlayer().getUniqueId(), "death", plain(event.deathMessage()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onAdvancement(PlayerAdvancementDoneEvent event) {
        var display = event.getAdvancement().getDisplay();
        if (display == null || !display.doesAnnounceToChat() && display.isHidden()) {
            return;
        }
        book.note(event.getPlayer().getUniqueId(), "advancement", plain(display.title()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onKick(PlayerKickEvent event) {
        book.note(event.getPlayer().getUniqueId(), "kick", plain(event.reason()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onWorld(PlayerChangedWorldEvent event) {
        book.note(event.getPlayer().getUniqueId(), "world", event.getFrom().getName() + " → " + event.getPlayer().getWorld().getName());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onGameMode(PlayerGameModeChangeEvent event) {
        book.note(event.getPlayer().getUniqueId(), "gamemode", event.getNewGameMode().name().toLowerCase(java.util.Locale.ROOT));
    }

    void flush() {
        book.flush();
    }

    void stop() {
        book.stop();
    }
}
