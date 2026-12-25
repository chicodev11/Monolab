package cc.mnlab.addon;

record DriveOrder(double forward, double left, boolean jump, float yaw, float pitch) {
    static final class Stride {
        private static final double LEAP = 0.42;
        private static final double REST = -0.0784;
        private static final int LONGEST_LEAP = 60;

        private double fall = REST;
        private int leap;
        private boolean left;
        private boolean moved;

        double up(DriveOrder order, boolean flying, boolean floating, boolean climbing, boolean ground) {
            if (flying || floating || climbing) {
                leap = 0;
                if (flying) {
                    return order.jump() ? 0.3 : 0;
                }
                return floating ? order.jump() ? 0.12 : -0.04 : order.jump() || order.forward() > 0 ? 0.12 : 0;
            }
            if (leap > 0) {
                left |= !ground;
                fall = (fall - 0.08) * 0.98;
                leap = (ground && left) || leap > LONGEST_LEAP ? 0 : leap + 1;
            } else if (!ground) {
                fall = (fall - 0.08) * 0.98;
            } else if (order.jump()) {
                fall = LEAP;
                leap = 1;
                left = false;
            } else {
                fall = REST;
            }
            return fall;
        }

        boolean steady() {
            return leap == 0;
        }

        boolean pushes(DriveOrder order) {
            boolean moves = !order.still() || leap > 0;
            boolean push = moves || moved;
            moved = moves;
            return push;
        }
    }

    static final double WALK = 0.2159;

    static DriveOrder of(String[] parts) {
        double forward = Double.parseDouble(parts[2]);
        double left = Double.parseDouble(parts[3]);
        float yaw = Float.parseFloat(parts[5]);
        float pitch = Float.parseFloat(parts[6]);
        if (!Double.isFinite(forward) || !Double.isFinite(left) || !Float.isFinite(yaw) || !Float.isFinite(pitch)) {
            throw new NumberFormatException("order");
        }
        double length = Math.max(1, Math.hypot(forward, left));
        return new DriveOrder(forward / length, left / length, "1".equals(parts[4]), yaw % 360, Math.max(-90, Math.min(90, pitch)));
    }

    boolean still() {
        return forward == 0 && left == 0 && !jump;
    }

    double[] push(double speed) {
        double angle = Math.toRadians(yaw);
        return new double[] {
            (left * Math.cos(angle) - forward * Math.sin(angle)) * speed, (forward * Math.cos(angle) + left * Math.sin(angle)) * speed
        };
    }

    double[] ahead() {
        double turn = Math.toRadians(yaw), tilt = Math.toRadians(pitch);
        return new double[] {-Math.sin(turn) * Math.cos(tilt), -Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)};
    }
}
