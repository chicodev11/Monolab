package cc.mnlab.addon;

import java.nio.file.Path;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

final class PregenDesk {
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(work -> {
        Thread thread = new Thread(work, "Monolab-pregen");
        thread.setDaemon(true);
        return thread;
    });
    private final Pregen pregen;
    private final Consumer<String> say;
    private final BiConsumer<String, Throwable> warn;

    PregenDesk(Pregen.Ground ground, Path folder, Consumer<String> say, BiConsumer<String, Throwable> warn) {
        this.say = say;
        this.warn = warn;
        pregen = new Pregen(ground, folder, say, warn);
        worker.execute(() -> quietly(pregen::wake));
        worker.scheduleWithFixedDelay(() -> quietly(pregen::step), 1_000, Pregen.STEP_MS, TimeUnit.MILLISECONDS);
    }

    void obey(String line) {
        try {
            worker.execute(() -> quietly(() -> {
                String wrong = pregen.obey(line.isBlank() ? new String[0] : line.trim().split("\\s+"));
                if (wrong != null) {
                    say.accept(wrong);
                }
            }));
        } catch (RejectedExecutionException stopped) {
            return;
        }
    }

    boolean awake() {
        return pregen.awake();
    }

    void stop() {
        worker.shutdownNow();
        pregen.stop();
    }

    private void quietly(Runnable work) {
        try {
            work.run();
        } catch (RuntimeException | LinkageError trouble) {
            pregen.stop();
            warn.accept("Chunk generation stopped because of a problem.", trouble);
        }
    }
}
