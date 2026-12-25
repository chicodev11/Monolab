package cc.mnlab.addon;

final class DrivePaceTest {
    private DrivePaceTest() {}

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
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
        pace.push(1, 2, 3, 1000);
        check(pace.push(1050) != null && pace.push(1200) == null, "kept pushing");
        pace.push(1, 2, 3, 1300);
        pace.rest();
        check(pace.push(1301) == null, "pushed at rest");
        System.out.println("DrivePaceTest passed");
    }
}
