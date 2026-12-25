package cc.mnlab.addon;

import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;

final class DriveHands {
    interface Body<T> {
        boolean strike() throws ReflectiveOperationException;

        T aim();

        void dig(T block, Dig stage) throws ReflectiveOperationException;

        float crack(T block);

        boolean gone(T block);

        void wave();

        boolean using();

        void use() throws ReflectiveOperationException;

        void letGo() throws ReflectiveOperationException;

        void pose(boolean sneak, boolean sprint);

        void slot(int at);

        void drop(boolean all);

        void swap();

        void fly();

        void click(boolean own, int at, int button, boolean shift) throws ReflectiveOperationException;
    }

    enum Dig { START, STOP, FINISH }

    static final int[] PACK = {5, 6, 7, 8, 45};
    private static final int MOST = 24;
    private static final int REST = 5;
    private static final int AGAIN = 4;
    private static final int SWING = 5;

    private record Deed(String kind, int a, int b, int c, int d) {}

    private final Queue<Deed> deeds = new ConcurrentLinkedQueue<>();
    private boolean leftHeard;
    private boolean rightHeard;
    private volatile boolean sneak;
    private volatile boolean sprint;
    private volatile boolean pack;
    private boolean left;
    private boolean right;
    private boolean posedSneak;
    private boolean posedSprint;
    private Object digging;
    private float progress;
    private int rest;
    private int again;
    private int swing;

    boolean hear(String[] parts) {
        try {
            switch (parts[0]) {
                case "pose" -> {
                    sneak = on(parts, 2);
                    sprint = on(parts, 3);
                }
                case "hold" -> hold(on(parts, 2), on(parts, 3));
                case "pack" -> pack = on(parts, 2);
                case "slot" -> add(new Deed("slot", Math.floorMod(Integer.parseInt(parts[2]), 9), 0, 0, 0));
                case "drop" -> add(new Deed("drop", flag(parts, 2), 0, 0, 0));
                case "swap", "fly" -> add(new Deed(parts[0], 0, 0, 0, 0));
                case "click" -> add(new Deed("click", flag(parts, 2), Integer.parseInt(parts[3]), flag(parts, 4), flag(parts, 5)));
                default -> {
                    return false;
                }
            }
        } catch (NumberFormatException | ArrayIndexOutOfBoundsException broken) {
            return true;
        }
        return true;
    }

    private synchronized void hold(boolean leftNow, boolean rightNow) {
        if (leftNow != leftHeard) {
            add(new Deed("left", leftNow ? 1 : 0, 0, 0, 0));
        }
        if (rightNow != rightHeard) {
            add(new Deed("right", rightNow ? 1 : 0, 0, 0, 0));
        }
        leftHeard = leftNow;
        rightHeard = rightNow;
    }

    private void add(Deed deed) {
        if (deeds.size() < MOST) {
            deeds.add(deed);
        }
    }

    private static boolean on(String[] parts, int at) {
        return "1".equals(parts[at]);
    }

    private static int flag(String[] parts, int at) {
        return on(parts, at) ? 1 : 0;
    }

    boolean pack() {
        return pack;
    }

    void shut() {
        pack = false;
    }

    boolean sneaks() {
        return sneak;
    }

    double pace(DriveOrder order) {
        return sneak ? 0.3 : sprint && order.forward() > 0 ? 1.3 : 1;
    }

    void rest() {
        deeds.removeIf(one -> !one.kind().equals("left") && !one.kind().equals("right"));
    }

    <T> void work(Body<T> body, boolean idle) throws ReflectiveOperationException {
        if (sneak != posedSneak || sprint != posedSprint) {
            posedSneak = sneak;
            posedSprint = sprint;
            body.pose(sneak, sprint);
        }
        for (Deed deed = deeds.poll(); deed != null; deed = deeds.poll()) {
            switch (deed.kind()) {
                case "left" -> {
                    left = deed.a() == 1;
                    if (left && !body.strike()) {
                        rest = 0;
                        begin(body);
                    }
                }
                case "right" -> {
                    right = deed.a() == 1;
                    again = AGAIN;
                    if (right) {
                        body.use();
                    } else if (body.using()) {
                        body.letGo();
                    }
                }
                case "slot" -> body.slot(deed.a());
                case "drop" -> body.drop(deed.a() == 1);
                case "swap" -> body.swap();
                case "fly" -> body.fly();
                case "click" -> body.click(deed.a() == 1, deed.b(), deed.c(), deed.d() == 1);
                default -> {}
            }
        }
        if (idle) {
            halt(body);
            return;
        }
        if (right && !body.using() && --again <= 0) {
            again = AGAIN;
            body.use();
        }
        dig(body);
    }

    private <T> void begin(Body<T> body) throws ReflectiveOperationException {
        T aim = body.aim();
        if (aim == null) {
            return;
        }
        progress = 0;
        swing = 0;
        body.dig(aim, Dig.START);
        if (body.gone(aim)) {
            rest = REST;
        } else {
            digging = aim;
        }
    }

    @SuppressWarnings("unchecked")
    private <T> void dig(Body<T> body) throws ReflectiveOperationException {
        if (rest > 0) {
            rest--;
        }
        T now = left ? body.aim() : null;
        if (digging != null && !digging.equals(now)) {
            halt(body);
        }
        if (now == null) {
            return;
        }
        if (digging == null) {
            if (rest == 0) {
                begin(body);
            }
            return;
        }
        if (++swing >= SWING) {
            swing = 0;
            body.wave();
        }
        progress += body.crack(now);
        if (progress >= 1) {
            digging = null;
            rest = REST;
            body.dig(now, Dig.FINISH);
        }
    }

    @SuppressWarnings("unchecked")
    private <T> void halt(Body<T> body) throws ReflectiveOperationException {
        if (digging != null) {
            T was = (T) digging;
            digging = null;
            body.dig(was, Dig.STOP);
        }
    }

    <T> void end(Body<T> body) {
        try {
            halt(body);
            if (right && body.using()) {
                body.letGo();
            }
        } catch (ReflectiveOperationException | RuntimeException gone) {
            digging = null;
        }
        if (posedSneak || posedSprint) {
            body.pose(false, false);
        }
    }
}
