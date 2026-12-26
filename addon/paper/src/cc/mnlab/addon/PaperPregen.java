package cc.mnlab.addon;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.BiConsumer;
import net.kyori.adventure.text.Component;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

final class PaperPregen extends Command implements Pregen.Ground {
    private static final int LOOK_TICKS = 20;

    private final Plugin plugin;
    private final PregenDesk desk;
    private volatile double mspt;
    private volatile boolean kept;

    PaperPregen(Plugin plugin, Path folder, BiConsumer<String, Throwable> warn) {
        super("monolab", "Generate chunks ahead of time.", "/monolab pregen start <world> <x> <z> <radius x> <radius z> [square|circle]", List.of());
        setPermission("monolab.admin");
        this.plugin = plugin;
        desk = new PregenDesk(this, folder, plugin.getLogger()::info, warn);
        plugin.getServer().getGlobalRegionScheduler().runAtFixedRate(plugin, task -> look(), LOOK_TICKS, LOOK_TICKS);
    }

    void start() {
        plugin.getServer().getCommandMap().register("monolab", this);
    }

    void stop() {
        desk.stop();
    }

    private void look() {
        try {
            mspt = plugin.getServer().getAverageTickTime();
        } catch (UnsupportedOperationException regions) {
            mspt = 0;
        }
        if (kept && !desk.awake()) {
            stayUp(false);
        }
    }

    private void stayUp(boolean on) {
        kept = on;
        try {
            plugin.getServer().getClass().getMethod("allowPausing", Plugin.class, boolean.class).invoke(plugin.getServer(), plugin, !on);
        } catch (ReflectiveOperationException older) {
            return;
        }
    }

    @Override
    public boolean execute(CommandSender sender, String label, String[] args) {
        if (!testPermission(sender)) {
            return true;
        }
        if (args.length == 0 || !args[0].equals("pregen")) {
            sender.sendMessage(Component.text(getUsage()));
            return true;
        }
        if (sender instanceof Player) {
            sender.sendMessage(Component.text("The answer is in the server console."));
        }
        desk.obey(args.length == 1 ? "status" : String.join(" ", List.of(args).subList(1, args.length)));
        return true;
    }

    @Override
    public List<String> tabComplete(CommandSender sender, String label, String[] args) {
        List<String> words = args.length == 1 ? List.of("pregen") : args.length == 2 ? List.of("start", "pause", "continue", "cancel", "status") : List.of();
        return words.stream().filter(one -> one.startsWith(args[args.length - 1])).toList();
    }

    private World world(String name) {
        org.bukkit.NamespacedKey key = name.contains(":") ? org.bukkit.NamespacedKey.fromString(name) : null;
        return key == null ? plugin.getServer().getWorld(name) : plugin.getServer().getWorld(key);
    }

    @Override
    public boolean has(String world) {
        return world(world) != null;
    }

    @Override
    public Path regions(String world) {
        World found = world(world);
        if (found == null) {
            return null;
        }
        Path folder = found.getWorldFolder().toPath();
        String inside = switch (found.getEnvironment()) {
            case NETHER -> "DIM-1/region";
            case THE_END -> "DIM1/region";
            default -> "region";
        };
        for (String one : new String[] {"dimensions/" + found.getKey().getNamespace() + "/" + found.getKey().getKey() + "/region", inside, "region"}) {
            if (Files.isDirectory(folder.resolve(one))) {
                return folder.resolve(one);
            }
        }
        return null;
    }

    @Override
    public void make(String world, int x, int z, Runnable done) {
        World found = world(world);
        if (found == null) {
            done.run();
            return;
        }
        if (!kept) {
            stayUp(true);
        }
        found.getChunkAtAsync(x, z, true).whenComplete((chunk, failed) -> done.run());
    }

    @Override
    public int loaded(String world) {
        World found = world(world);
        return found == null ? 0 : found.getChunkCount();
    }

    @Override
    public int players() {
        return plugin.getServer().getOnlinePlayers().size();
    }

    @Override
    public double mspt() {
        return mspt;
    }
}
