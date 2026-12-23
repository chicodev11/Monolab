package cc.mnlab.addon;

public final class RollbackPlanTest {
    private static void check(boolean fine, String what) {
        if (!fine) {
            throw new AssertionError(what);
        }
    }

    public static void main(String[] args) {
        String air = "minecraft:air", stone = "minecraft:stone", dirt = "minecraft:dirt";
        RollbackPlan plan = new RollbackPlan();
        plan.block(1, 64, 0, stone, air, new byte[] {1});
        plan.block(1, 64, 0, air, "minecraft:tnt", null);
        plan.block(3, 64, 0, air, dirt, null);
        plan.block(3, 64, 0, dirt, air, null);
        check(plan.steps().size() == 1, "one position is left");
        check(plan.steps().get(0).target().equals(stone), "goes back to the oldest state in the range");
        check(plan.steps().get(0).nbt() != null, "keeps what the oldest block held");
        check(plan.steps().get(0).expected().equals("minecraft:tnt"), "expects the newest state");
        plan.item(1, 64, 0, "AAAA", 5);
        plan.item(1, 64, 0, "AAAA", -2);
        plan.item(1, 64, 0, "BBBB", 2);
        plan.item(1, 64, 0, "BBBB", -2);
        check(plan.goods().size() == 1 && plan.goods().get(0).count() == 3, "adds up what was taken");

        check(RollbackPlan.fit("minecraft:air", "minecraft:air", "minecraft:stone") == RollbackPlan.Fit.READY, "ready");
        check(RollbackPlan.fit("minecraft:water[level=3]", "minecraft:air", "minecraft:stone") == RollbackPlan.Fit.READY, "water in the hole");
        check(RollbackPlan.fit("minecraft:stone", "minecraft:air", "minecraft:stone") == RollbackPlan.Fit.ALREADY, "already back");
        check(RollbackPlan.fit("minecraft:gold_block", "minecraft:air", "minecraft:stone") == RollbackPlan.Fit.CHANGED, "someone built here");
        System.out.println("RollbackPlanTest passed");
    }
}
