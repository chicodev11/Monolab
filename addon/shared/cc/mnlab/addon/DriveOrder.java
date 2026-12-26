package cc.mnlab.addon;

record DriveOrder(double forward, double left, boolean jump, float yaw, float pitch) {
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

    double[] heading(double speed) {
        double angle = Math.toRadians(yaw);
        return new double[] {-Math.sin(angle) * speed, Math.cos(angle) * speed};
    }

    double[] ahead() {
        double turn = Math.toRadians(yaw), tilt = Math.toRadians(pitch);
        return new double[] {-Math.sin(turn) * Math.cos(tilt), -Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)};
    }
}
