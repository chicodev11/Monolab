package cc.mnlab.addon;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.util.RayTraceResult;

record PaperHands(Player player, DriveOrder order) implements DriveHands.Body<PaperHands.Aim> {
    record Aim(Block block, BlockFace side) {
        @Override
        public boolean equals(Object other) {
            return other instanceof Aim one && one.block.equals(block);
        }

        @Override
        public int hashCode() {
            return block.hashCode();
        }
    }

    static boolean took(Object result) throws ReflectiveOperationException {
        for (Class<?> type = result.getClass(); type != null; type = type.getSuperclass()) {
            for (Class<?> shape : shapes(type)) {
                try {
                    return (boolean) shape.getMethod("consumesAction").invoke(result);
                } catch (NoSuchMethodException | IllegalAccessException other) {
                    continue;
                }
            }
        }
        return false;
    }

    private static Class<?>[] shapes(Class<?> type) {
        Class<?>[] all = type.getInterfaces();
        Class<?>[] out = new Class<?>[all.length + 1];
        out[0] = type;
        System.arraycopy(all, 0, out, 1, all.length);
        return out;
    }

    private Object handle() throws ReflectiveOperationException {
        return player.getClass().getMethod("getHandle").invoke(player);
    }

    private static Class<?> type(Object handle, String name) throws ClassNotFoundException {
        return handle.getClass().getClassLoader().loadClass("net.minecraft." + name);
    }

    private static Object call(Object on, String name, Object... with) throws ReflectiveOperationException {
        for (Method one : on.getClass().getMethods()) {
            if (one.getName().equals(name) && fits(one.getParameterTypes(), with)) {
                try {
                    return one.invoke(on, with);
                } catch (InvocationTargetException inner) {
                    if (inner.getCause() instanceof RuntimeException broken) {
                        throw broken;
                    }
                    throw inner;
                }
            }
        }
        throw new NoSuchMethodException(on.getClass().getName() + "." + name);
    }

    private static boolean fits(Class<?>[] types, Object[] with) {
        if (types.length != with.length) {
            return false;
        }
        for (int at = 0; at < types.length; at++) {
            Class<?> type = types[at];
            boolean plain = type == int.class && with[at] instanceof Integer || type == boolean.class && with[at] instanceof Boolean;
            if (!plain && !type.isInstance(with[at])) {
                return false;
            }
        }
        return true;
    }

    @Override
    public boolean strike() {
        return PlayerDriver.hit(player, order);
    }

    @Override
    public Aim aim() {
        RayTraceResult found = PlayerDriver.block(player, order);
        return found == null ? null : new Aim(found.getHitBlock(), found.getHitBlockFace());
    }

    @Override
    public void dig(Aim aim, DriveHands.Dig stage) throws ReflectiveOperationException {
        Object handle = handle();
        String action = switch (stage) {
            case START -> "START_DESTROY_BLOCK";
            case STOP -> "ABORT_DESTROY_BLOCK";
            case FINISH -> "STOP_DESTROY_BLOCK";
        };
        Block block = aim.block();
        Object at = type(handle, "core.BlockPos").getConstructor(int.class, int.class, int.class).newInstance(block.getX(), block.getY(), block.getZ());
        call(handle.getClass().getField("gameMode").get(handle), "handleBlockBreakAction", at,
                PlayerDriver.constant(type(handle, "network.protocol.game.ServerboundPlayerActionPacket$Action"), action),
                PlayerDriver.constant(type(handle, "core.Direction"), aim.side().name()), player.getWorld().getMaxHeight(), 0);
    }

    @Override
    public float crack(Aim aim) {
        return aim.block().getBreakSpeed(player);
    }

    @Override
    public boolean gone(Aim aim) {
        return aim.block().getType().isAir();
    }

    @Override
    public void wave() {
        player.swingMainHand();
    }

    @Override
    public boolean using() {
        return player.isHandRaised();
    }

    @Override
    public void use() throws ReflectiveOperationException {
        Entity near = PlayerDriver.facing(player, order);
        if (near != null && touch(near)) {
            player.swingMainHand();
            return;
        }
        if (PlayerDriver.use(player, order) || player.getInventory().getItemInMainHand().isEmpty()) {
            return;
        }
        Object handle = handle();
        Object result = call(handle.getClass().getField("gameMode").get(handle), "useItem", handle, call(handle, "level"),
                call(handle, "getMainHandItem"), hand(handle));
        if (took(result) && !using()) {
            player.swingMainHand();
        }
    }

    private static Object hand(Object handle) throws ReflectiveOperationException {
        return PlayerDriver.constant(type(handle, "world.InteractionHand"), "MAIN_HAND");
    }

    private boolean touch(Entity near) throws ReflectiveOperationException {
        if (!new org.bukkit.event.player.PlayerInteractEntityEvent(player, near).callEvent()) {
            return true;
        }
        Object handle = handle();
        Object other = near.getClass().getMethod("getHandle").invoke(near);
        try {
            return took(call(handle, "interactOn", other, hand(handle)));
        } catch (NoSuchMethodException newer) {
            Object spot = type(handle, "world.phys.Vec3").getConstructor(double.class, double.class, double.class).newInstance(0, near.getHeight() / 2, 0);
            return took(call(handle, "interactOn", other, hand(handle), spot));
        }
    }

    @Override
    public void letGo() throws ReflectiveOperationException {
        call(handle(), "releaseUsingItem");
    }

    @Override
    public void pose(boolean sneak, boolean sprint) {
        player.setSneaking(sneak);
        player.setSprinting(sprint);
    }

    @Override
    public void slot(int at) {
        player.getInventory().setHeldItemSlot(at);
    }

    @Override
    public void drop(boolean all) {
        player.dropItem(all);
    }

    @Override
    public void swap() {
        PlayerInventory own = player.getInventory();
        ItemStack off = own.getItemInOffHand();
        own.setItemInOffHand(own.getItemInMainHand());
        own.setItemInMainHand(off);
    }

    @Override
    public void fly() {
        if (player.getAllowFlight()) {
            player.setFlying(!player.isFlying());
        }
    }

    @Override
    public void click(boolean own, int at, int button, boolean shift) throws ReflectiveOperationException {
        InventoryView view = player.getOpenInventory();
        InventoryType kind = view.getType();
        boolean pack = kind == InventoryType.CRAFTING || kind == InventoryType.CREATIVE;
        int slot = pack ? inPack(own, at) : inView(view, own, at);
        if (slot < 0) {
            return;
        }
        ItemStack held = player.getItemOnCursor();
        ItemStack there = view.getItem(slot);
        ClickType click = shift ? button == 1 ? ClickType.SHIFT_RIGHT : ClickType.SHIFT_LEFT : button == 1 ? ClickType.RIGHT : ClickType.LEFT;
        InventoryClickEvent event = new InventoryClickEvent(view, view.getSlotType(slot), slot, click, action(held, there, button == 1, shift));
        if (!event.callEvent() || event.getResult() == Event.Result.DENY) {
            player.updateInventory();
            return;
        }
        Object handle = handle();
        Object menu = handle.getClass().getField("containerMenu").get(handle);
        for (Method one : menu.getClass().getMethods()) {
            if (one.getName().equals("clicked") && one.getParameterCount() == 4) {
                one.invoke(menu, slot, button, PlayerDriver.constant(one.getParameterTypes()[2], shift ? "QUICK_MOVE" : "PICKUP"), handle);
                player.updateInventory();
                return;
            }
        }
        throw new NoSuchMethodException("clicked");
    }

    private static int inPack(boolean own, int at) {
        if (own) {
            return at < 0 || at > 35 ? -1 : at < 9 ? 36 + at : at;
        }
        return at >= 0 && at < DriveHands.PACK.length ? DriveHands.PACK[at] : -1;
    }

    private static int inView(InventoryView view, boolean own, int at) {
        if (!own) {
            return at >= 0 && at < view.getTopInventory().getSize() ? at : -1;
        }
        for (int raw = view.getTopInventory().getSize(); raw < view.countSlots(); raw++) {
            if (view.convertSlot(raw) == at) {
                return raw;
            }
        }
        return -1;
    }

    private static InventoryAction action(ItemStack held, ItemStack there, boolean right, boolean shift) {
        boolean full = there != null && !there.isEmpty();
        if (shift) {
            return full ? InventoryAction.MOVE_TO_OTHER_INVENTORY : InventoryAction.NOTHING;
        }
        if (held.isEmpty()) {
            return !full ? InventoryAction.NOTHING : right ? InventoryAction.PICKUP_HALF : InventoryAction.PICKUP_ALL;
        }
        if (!full || held.isSimilar(there)) {
            return right ? InventoryAction.PLACE_ONE : InventoryAction.PLACE_ALL;
        }
        return InventoryAction.SWAP_WITH_CURSOR;
    }
}
