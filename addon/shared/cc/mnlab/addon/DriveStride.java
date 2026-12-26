package cc.mnlab.addon;

final class DriveStride {
    record Body(boolean ground, boolean flying, boolean floating, boolean climbing, double speed, double slip, double spring, double height) {}

    record Force(double along, double up, double[] leap) {}

    static final double PLAIN_SLIP = 0.6;
    static final double PLAIN_SPEED = 0.1;
    private static final double KEY = 0.98;
    private static final double GRIP = 0.216;
    private static final double DRIFT = 0.02;
    private static final double FLIGHT = 0.05;
    private static final double SINK = 0.0784;
    private static final double LEAP = 0.42;
    private static final double SPRINT_LEAP = 0.2;
    private static final double CLIMB = 0.1176;
    private static final int LEAP_TICKS = 10;
    private static final int LEAP_REST = 4;
    private static final int LEFT_TICKS = 12;
    private static final int LEVEL_TICKS = 3;
    private static final double LEVEL = 0.005;
    private static final double FASTEST_LIFT = 1.5;

    private double height = Double.NaN;
    private double rise;
    private int level;
    private int since = LEAP_TICKS;
    private boolean leaping;
    private boolean left;
    private boolean held;

    Force step(DriveOrder order, boolean sneak, boolean sprint, Body body) {
        boolean carried = carried(body.height());
        since = Math.min(since + 1, 1_000);
        left |= !body.ground();
        if (leaping && (since > LEFT_TICKS || (left && body.ground()))) {
            leaping = false;
        }
        double pace = sneak ? 0.3 : 1;
        boolean fast = sprint && !sneak && order.forward() > 0;
        if (body.flying()) {
            double lift = order.jump() == sneak ? 0 : (order.jump() ? 3 : -3) * FLIGHT;
            return new Force(FLIGHT * KEY * (sprint && order.forward() > 0 ? 2 : 1), lift, null);
        }
        if (body.floating()) {
            return new Force(DRIFT * KEY * pace, order.jump() ? 0.04 : sneak ? -0.04 : 0, null);
        }
        double quick = fast ? 1.3 : 1;
        boolean stands = !leaping && (body.ground() || carried) && !body.climbing();
        double along = KEY * pace * quick * (stands ? body.speed() * GRIP / Math.pow(body.ground() ? body.slip() : PLAIN_SLIP, 3) : DRIFT);
        if (body.climbing()) {
            double up = order.jump() ? SINK + Math.max(0, CLIMB - rise) * 0.3 : sneak && !order.jump() ? SINK : 0;
            return new Force(along, up, null);
        }
        boolean again = since >= LEAP_TICKS || (since >= LEAP_REST && !held);
        held = order.jump();
        if (!order.jump() || !stands || !again) {
            return new Force(along, 0, null);
        }
        since = 0;
        leaping = true;
        left = false;
        level = 0;
        double[] ahead = fast ? order.heading(SPRINT_LEAP) : new double[] {0, 0};
        return new Force(along, 0, new double[] {ahead[0], LEAP + body.spring() + SINK, ahead[1]});
    }

    private boolean carried(double now) {
        double moved = Double.isNaN(height) ? Double.MAX_VALUE : now - height;
        level = Math.abs(moved - rise) < LEVEL && Math.abs(moved) < FASTEST_LIFT ? level + 1 : 0;
        rise = moved == Double.MAX_VALUE ? 0 : moved;
        height = now;
        return level >= LEVEL_TICKS;
    }
}
