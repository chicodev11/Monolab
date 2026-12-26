package cc.mnlab.addon;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

final class DrivePace {
    interface Line {
        boolean step(long now);
    }

    private static final long STEP_MS = 16;
    private static final double SMOOTH_MS = 30;
    private static final long FORCE_MS = 120;
    private static final double TICK_MS = 50;
    private static final double LONGEST_SHARE = 2;
    private static final long REPEAT_MS = 100;

    private float yaw;
    private float pitch;
    private long at;
    private long told;
    private long shoved;
    private volatile DriveStride.Force force;
    private volatile long forced;
    private final AtomicReference<double[]> leap = new AtomicReference<>();

    DrivePace(float yaw, float pitch, long now) {
        this.yaw = yaw;
        this.pitch = pitch;
        at = now;
    }

    static float apart(float from, float to) {
        return ((to - from) % 360 + 540) % 360 - 180;
    }

    float[] look(DriveOrder order, long now) {
        double share = 1 - Math.exp(-Math.max(0, now - at) / SMOOTH_MS);
        at = now;
        float turn = apart(yaw, order.yaw());
        float tilt = order.pitch() - pitch;
        boolean still = Math.abs(turn) < 0.01f && Math.abs(tilt) < 0.01f;
        if (still && now - told < REPEAT_MS) {
            return null;
        }
        boolean near = Math.abs(turn) < 0.05f && Math.abs(tilt) < 0.05f;
        yaw = near ? order.yaw() : (float) (yaw + turn * share);
        pitch = near ? order.pitch() : (float) (pitch + tilt * share);
        told = now;
        return new float[] {yaw, pitch};
    }

    void force(DriveStride.Force next, long now) {
        if (next.leap() != null) {
            leap.set(next.leap());
        }
        force = next;
        forced = now;
    }

    void rest() {
        force = null;
        leap.set(null);
    }

    double[] shove(DriveOrder order, long now) {
        double share = Math.min(LONGEST_SHARE, Math.max(0, now - shoved) / TICK_MS);
        shoved = now;
        DriveStride.Force held = force;
        if (held == null || now - forced >= FORCE_MS) {
            return null;
        }
        double[] kick = leap.getAndSet(null);
        double[] along = order.push(held.along() * share);
        double x = along[0] + (kick == null ? 0 : kick[0]);
        double y = held.up() * share + (kick == null ? 0 : kick[1]);
        double z = along[1] + (kick == null ? 0 : kick[2]);
        return x == 0 && y == 0 && z == 0 ? null : new double[] {x, y, z};
    }

    static ScheduledExecutorService clock() {
        return Executors.newSingleThreadScheduledExecutor(work -> {
            Thread thread = new Thread(work, "Monolab-drive");
            thread.setDaemon(true);
            return thread;
        });
    }

    static void run(ScheduledExecutorService clock, Line line) {
        clock.scheduleAtFixedRate(() -> {
            if (!line.step(System.currentTimeMillis())) {
                throw new java.util.concurrent.CancellationException();
            }
        }, STEP_MS, STEP_MS, TimeUnit.MILLISECONDS);
    }
}
