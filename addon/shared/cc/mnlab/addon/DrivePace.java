package cc.mnlab.addon;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

final class DrivePace {
    interface Line {
        boolean step(long now);
    }

    private static final long STEP_MS = 16;
    private static final double SMOOTH_MS = 30;
    private static final long PUSH_MS = 120;
    private static final long REPEAT_MS = 100;

    private float yaw;
    private float pitch;
    private long at;
    private long told;
    private volatile double[] push;
    private volatile long pushed;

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

    void push(double x, double y, double z, long now) {
        push = new double[] {x, y, z};
        pushed = now;
    }

    void rest() {
        push = null;
    }

    double[] push(long now) {
        double[] last = push;
        return last != null && now - pushed < PUSH_MS ? last : null;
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
