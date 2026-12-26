package cc.mnlab.addon;

final class DrivePaceTest {
    private DrivePaceTest() {}

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }

    private static void near(double got, double want, String what) {
        check(Math.abs(got - want) < 0.003, what + " " + got);
    }

    private static DriveStride.Body body(boolean ground, double height) {
        return new DriveStride.Body(ground, false, false, false, 0.1, 0.6, 0, height);
    }

    private static double walk(boolean sprint, boolean sneak, double lift) {
        DriveOrder order = new DriveOrder(1, 0, false, 0, 0);
        DriveStride stride = new DriveStride();
        double speed = 0;
        double last = 0;
        for (int tick = 0; tick < 60; tick++) {
            speed += stride.step(order, sneak, sprint, body(lift == 0, tick * lift)).along();
            last = speed;
            speed *= 0.546;
        }
        return last;
    }

    private static double leap() {
        DriveOrder order = new DriveOrder(0, 0, true, 0, 0);
        DriveStride stride = new DriveStride();
        double up = -0.0784;
        double height = 0;
        double top = 0;
        for (int tick = 0; tick < 12; tick++) {
            DriveStride.Force force = stride.step(order, false, false, body(height == 0, height));
            up += force.up() + (force.leap() == null ? 0 : force.leap()[1]);
            height = Math.max(0, height + up);
            top = Math.max(top, height);
            up = (up - 0.08) * 0.98;
        }
        return top;
    }

    public static void main(String[] args) {
        DriveOrder order = new DriveOrder(0, 0, false, -170, 20);
        DrivePace pace = new DrivePace(170, 0, 0);
        float before = 170;
        float most = 0;
        for (long now = 16; now <= 400; now += 16) {
            float[] look = pace.look(order, now);
            if (look != null) {
                float step = DrivePace.apart(before, look[0]);
                check(step >= -0.001f, "turned the long way");
                most = Math.max(most, step);
                before = look[0];
            }
        }
        check(Math.abs(DrivePace.apart(before, -170)) < 0.01f, "didn't arrive");
        check(most < 10, "jumped " + most);
        check(pace.look(order, 401) == null, "said the same thing twice");
        check(pace.look(order, 600) != null, "went quiet");
        DriveOrder ahead = new DriveOrder(1, 0, false, 0, 0);
        pace.force(new DriveStride.Force(1, 2, null), 1000);
        check(pace.shove(ahead, 1050) != null && pace.shove(ahead, 1200) == null, "kept pushing");
        pace.force(new DriveStride.Force(1, 2, new double[] {0, 1, 0}), 1300);
        pace.rest();
        check(pace.shove(ahead, 1301) == null, "pushed at rest");
        near(walk(false, false, 0), 0.2159, "walk");
        near(walk(true, false, 0), 0.2806, "sprint");
        near(walk(false, true, 0), 0.0648, "sneak");
        near(walk(false, false, 0.15), 0.2159, "walk on a lift the server thinks is air");
        double top = leap();
        check(top > 1.2 && top < 1.35, "leapt " + top);
        System.out.println("DrivePaceTest passed");
    }
}
