package cc.mnlab.addon;

import io.papermc.paper.event.player.AsyncChatEvent;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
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
    private static final int CHAT_KEPT = 30;
    private static final long CHAT_MS = 15 * 60 * 1000L;
    private static final long WAIT_MS = 30_000;
    private static final int MOST_REASON = 300;
    private static final int MOST_LINES = 1000;

    private final Plugin plugin;
    private final Path file;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Deque<Said> chat = new ArrayDeque<>();
    private final Map<UUID, Long> last = new ConcurrentHashMap<>();

    private record Said(long at, String line) {}

    Reports(Plugin plugin, Path folder, BiConsumer<String, Throwable> onTrouble) {
        super("report", "Report a player to the server owner.", "/report <player> <reason>", List.of());
        this.plugin = plugin;
        this.file = folder.resolve("reports.jsonl");
        this.onTrouble = onTrouble;
    }

    void start() {
        plugin.getServer().getCommandMap().register("monolab", this);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChat(AsyncChatEvent event) {
        String text = PlainTextComponentSerializer.plainText().serialize(event.message());
        synchronized (chat) {
            chat.addLast(new Said(System.currentTimeMillis(), event.getPlayer().getName() + ": " + text));
            while (chat.size() > CHAT_KEPT) {
                chat.removeFirst();
            }
        }
    }

    @Override
    public boolean execute(CommandSender sender, String label, String[] args) {
        if (!(sender instanceof Player player)) {
            sender.sendMessage(Component.text("Only players can report."));
            return true;
        }
        boolean korean = Locale.KOREAN.getLanguage().equals(player.locale().getLanguage());
        if (!AddonConfig.on("reports")) {
            say(player, korean ? "이 서버는 신고를 받지 않아요." : "This server doesn't take reports.");
            return true;
        }
        if (args.length < 2) {
            say(player, korean ? "이렇게 써 주세요: /report <플레이어> <이유>" : "Use it like this: /report <player> <reason>");
            return true;
        }
        long now = System.currentTimeMillis();
        last.values().removeIf(at -> now - at >= WAIT_MS);
        if (last.containsKey(player.getUniqueId())) {
            say(player, korean ? "잠시 뒤에 다시 신고해 주세요." : "Please wait a moment before reporting again.");
            return true;
        }
        Player target = plugin.getServer().getPlayerExact(args[0]);
        var known = target != null ? target : plugin.getServer().getOfflinePlayerIfCached(args[0]);
        if (known == null || known.getName() == null) {
            say(player, korean ? args[0] + " 님을 찾지 못했어요." : "Couldn't find " + args[0] + ".");
            return true;
        }
        String reason = String.join(" ", List.of(args).subList(1, args.length));
        if (reason.length() > MOST_REASON) {
            reason = reason.substring(0, MOST_REASON);
        }
        Json line = new Json()
                .put("at", now)
                .put("player", player.getName())
                .put("target", known.getName())
                .put("targetUuid", known.getUniqueId().toString())
                .put("reason", reason)
                .raw("here", spot(player));
        if (target != null) {
            line.raw("there", spot(target));
        }
        String text = line.put("chat", recent(now)).end();
        last.put(player.getUniqueId(), now);
        plugin.getServer().getAsyncScheduler().runNow(plugin, task -> write(text));
        say(player, korean ? "신고했어요. 서버 관리자가 확인할 거예요." : "Reported. The server owner will take a look.");
        return true;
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

    private static void say(Player player, String text) {
        player.sendMessage(Component.text(text));
    }

    private static String spot(Player player) {
        Location at = player.getLocation();
        return new Json()
                .put("world", at.getWorld().getKey().toString())
                .put("x", (long) at.getBlockX())
                .put("y", (long) at.getBlockY())
                .put("z", (long) at.getBlockZ())
                .end();
    }

    private List<String> recent(long now) {
        List<String> out = new ArrayList<>();
        synchronized (chat) {
            for (Said one : chat) {
                if (now - one.at() <= CHAT_MS) {
                    out.add(one.line());
                }
            }
        }
        return out;
    }

    private synchronized void write(String line) {
        try {
            Files.writeString(file, line + "\n", StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            List<String> all = Files.readAllLines(file, StandardCharsets.UTF_8);
            if (all.size() > MOST_LINES) {
                Files.write(file, all.subList(all.size() - MOST_LINES / 2, all.size()), StandardCharsets.UTF_8);
            }
        } catch (IOException error) {
            onTrouble.accept("Couldn't write a report.", error);
        }
    }
}
