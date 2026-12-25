package cc.mnlab.addon;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

final class ReportBook {
    private static final int CHAT_KEPT = 30;
    private static final long CHAT_MS = 15 * 60 * 1000L;
    private static final long WAIT_MS = 30_000;
    private static final int MOST_REASON = 300;
    private static final int MOST_LINES = 1000;

    record Target(String name, UUID uuid, String spot) {}

    interface Finder {
        Target find(String name);
    }

    private final Path file;
    private final BiConsumer<String, Throwable> onTrouble;
    private final Consumer<Runnable> apart;
    private final Deque<Said> chat = new ArrayDeque<>();
    private final Map<UUID, Long> last = new ConcurrentHashMap<>();

    private record Said(long at, String line) {}

    ReportBook(Path folder, Consumer<Runnable> apart, BiConsumer<String, Throwable> onTrouble) {
        this.file = folder.resolve("reports.jsonl");
        this.apart = apart;
        this.onTrouble = onTrouble;
    }

    void said(String player, String text) {
        synchronized (chat) {
            chat.addLast(new Said(System.currentTimeMillis(), player + ": " + text));
            while (chat.size() > CHAT_KEPT) {
                chat.removeFirst();
            }
        }
    }

    static String spot(String world, int x, int y, int z) {
        return new Json().put("world", world).put("x", (long) x).put("y", (long) y).put("z", (long) z).end();
    }

    String report(UUID from, String name, String spot, boolean korean, String wanted, String why, Finder finder) {
        if (!AddonConfig.on("reports")) {
            return korean ? "이 서버는 신고를 받지 않아요." : "This server doesn't take reports.";
        }
        String reason = why == null ? "" : why.trim();
        if (wanted == null || reason.isEmpty()) {
            return korean ? "이렇게 써 주세요: /report <플레이어> <이유>" : "Use it like this: /report <player> <reason>";
        }
        long now = System.currentTimeMillis();
        last.values().removeIf(at -> now - at >= WAIT_MS);
        if (last.containsKey(from)) {
            return korean ? "잠시 뒤에 다시 신고해 주세요." : "Please wait a moment before reporting again.";
        }
        Target target = finder.find(wanted);
        if (target == null) {
            return korean ? wanted + " 님을 찾지 못했어요." : "Couldn't find " + wanted + ".";
        }
        Json line = new Json()
                .put("at", now)
                .put("player", name)
                .put("target", target.name())
                .put("targetUuid", target.uuid().toString())
                .put("reason", reason.length() > MOST_REASON ? reason.substring(0, MOST_REASON) : reason)
                .raw("here", spot);
        if (target.spot() != null) {
            line.raw("there", target.spot());
        }
        String text = line.put("chat", recent(now)).end();
        last.put(from, now);
        apart.accept(() -> write(text));
        return korean ? "신고했어요. 서버 관리자가 확인할 거예요." : "Reported. The server owner will take a look.";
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
