package cc.mnlab.addon;

import io.papermc.paper.event.player.AsyncChatEvent;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.BiConsumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.plugin.Plugin;

final class Reports extends Command implements Listener {
    private final Plugin plugin;
    private final ReportBook book;

    Reports(Plugin plugin, Path folder, BiConsumer<String, Throwable> onTrouble) {
        super("report", "Report a player to the server owner.", "/report <player> <reason>", List.of());
        this.plugin = plugin;
        this.book = new ReportBook(folder, work -> plugin.getServer().getAsyncScheduler().runNow(plugin, task -> work.run()), onTrouble);
    }

    void start() {
        plugin.getServer().getCommandMap().register("monolab", this);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChat(AsyncChatEvent event) {
        book.said(event.getPlayer().getName(), PlainTextComponentSerializer.plainText().serialize(event.message()));
    }

    @Override
    public boolean execute(CommandSender sender, String label, String[] args) {
        if (!(sender instanceof Player player)) {
            sender.sendMessage(Component.text("Only players can report."));
            return true;
        }
        boolean korean = Locale.KOREAN.getLanguage().equals(player.locale().getLanguage());
        String why = args.length < 2 ? null : String.join(" ", List.of(args).subList(1, args.length));
        player.sendMessage(Component.text(book.report(player.getUniqueId(), player.getName(), spot(player), korean, args.length == 0 ? null : args[0], why, this::find)));
        return true;
    }

    private ReportBook.Target find(String name) {
        Player target = plugin.getServer().getPlayerExact(name);
        var known = target != null ? target : plugin.getServer().getOfflinePlayerIfCached(name);
        return known == null || known.getName() == null ? null : new ReportBook.Target(known.getName(), known.getUniqueId(), target == null ? null : spot(target));
    }

    @Override
    public List<String> tabComplete(CommandSender sender, String label, String[] args) {
        if (args.length != 1 || !(sender instanceof Player player)) {
            return List.of();
        }
        String typed = args[0].toLowerCase(Locale.ROOT);
        List<String> out = new ArrayList<>();
        for (Player one : plugin.getServer().getOnlinePlayers()) {
            if (one != player && player.canSee(one) && one.getName().toLowerCase(Locale.ROOT).startsWith(typed)) {
                out.add(one.getName());
            }
        }
        return out;
    }

    private static String spot(Player player) {
        Location at = player.getLocation();
        return ReportBook.spot(at.getWorld().getKey().toString(), at.getBlockX(), at.getBlockY(), at.getBlockZ());
    }
}
