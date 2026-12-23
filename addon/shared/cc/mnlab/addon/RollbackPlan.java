package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class RollbackPlan {
    static final int MOST = 200_000;
    private static final Set<String> SOFT = Set.of(
            "minecraft:air", "minecraft:cave_air", "minecraft:void_air", "minecraft:fire", "minecraft:soul_fire",
            "minecraft:water", "minecraft:lava", "minecraft:snow", "minecraft:short_grass");

    enum Fit { READY, ALREADY, CHANGED }

    record Box(int x0, int y0, int z0, int x1, int y1, int z1) {}

    record Ask(String world, String player, long from, long to, Box box, boolean items) {}

    record Spot(int x, int y, int z) {}

    record Step(Spot spot, String expected, String target, byte[] nbt) {}

    record Goods(Spot spot, String stack, int count) {}

    private record Pile(Spot spot, String stack) {}

    private final Map<Spot, Step> steps = new LinkedHashMap<>();
    private final Map<Pile, Goods> goods = new LinkedHashMap<>();
    private boolean full;

    void block(int x, int y, int z, String from, String to, byte[] nbt) {
        Spot spot = new Spot(x, y, z);
        Step was = steps.get(spot);
        if (was == null && steps.size() >= MOST) {
            full = true;
            return;
        }
        steps.put(spot, was == null ? new Step(spot, to, from, nbt) : new Step(spot, to, was.target(), was.nbt()));
    }

    void item(int x, int y, int z, String stack, int taken) {
        Pile pile = new Pile(new Spot(x, y, z), stack);
        Goods was = goods.get(pile);
        if (was == null && goods.size() >= MOST) {
            full = true;
            return;
        }
        goods.put(pile, new Goods(pile.spot(), stack, (was == null ? 0 : was.count()) + taken));
    }

    boolean full() {
        return full;
    }

    List<Step> steps() {
        List<Step> out = new ArrayList<>();
        for (Step one : steps.values()) {
            if (!one.expected().equals(one.target())) {
                out.add(one);
            }
        }
        return out;
    }

    List<Goods> goods() {
        List<Goods> out = new ArrayList<>();
        for (Goods one : goods.values()) {
            if (one.count() != 0) {
                out.add(one);
            }
        }
        return out;
    }

    static Fit fit(String now, String expected, String target) {
        if (now.equals(target)) {
            return Fit.ALREADY;
        }
        String here = id(now), wanted = id(expected), back = id(target);
        if (here.equals(wanted) || SOFT.contains(wanted) && SOFT.contains(here)) {
            return Fit.READY;
        }
        return here.equals(back) ? Fit.ALREADY : Fit.CHANGED;
    }

    static String id(String state) {
        int at = state.indexOf('[');
        return at < 0 ? state : state.substring(0, at);
    }
}
