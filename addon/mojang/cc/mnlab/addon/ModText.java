package cc.mnlab.addon;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.BiFunction;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.network.chat.Style;
import net.minecraft.network.chat.TextColor;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;

final class ModText {
    private final MinecraftServer server;
    private final BiFunction<String, UUID, String> variables;
    private boolean noPermissions;

    ModText(MinecraftServer server, BiFunction<String, UUID, String> variables) {
        this.server = server;
        this.variables = variables;
    }

    private String builtIn(String name, ServerPlayer player) {
        return switch (name) {
            case "online" -> String.valueOf(server.getPlayerList().getPlayers().size());
            case "max" -> String.valueOf(server.getPlayerList().getMaxPlayers());
            case "tps" -> String.format(Locale.ROOT, "%.1f", Math.min(20.0, 1e9 / Math.max(1, server.getAverageTickTimeNanos())));
            case "player" -> player == null ? null : player.getScoreboardName();
            case "world" -> player == null ? null : ModParts.worldName(Bridge.levelOf(player));
            case "ping" -> player == null ? null : String.valueOf(player.connection.latency());
            default -> null;
        };
    }

    private String fill(String text, ServerPlayer player, Map<String, String> extra, boolean safe) {
        String out = variables.apply(text, player == null ? null : player.getUUID());
        for (Map.Entry<String, String> one : extra.entrySet()) {
            String tag = "<" + one.getKey() + ">";
            if (out.contains(tag)) {
                out = out.replace(tag, safe ? StudioMarkup.escape(one.getValue()) : one.getValue());
            }
        }
        for (String name : List.of("online", "max", "tps", "player", "world", "ping")) {
            String tag = "<" + name + ">";
            String value = out.contains(tag) ? builtIn(name, player) : null;
            if (value != null) {
                out = out.replace(tag, safe ? StudioMarkup.escape(value) : value);
            }
        }
        return out;
    }

    String plain(String text, ServerPlayer player, Map<String, String> extra) {
        return fill(text, player, extra, false);
    }

    Component render(String text, ServerPlayer player) {
        return render(text, player, Map.of(), Map.of());
    }

    Component render(String text, ServerPlayer player, Map<String, String> extra, Map<String, Component> slots) {
        return build(StudioMarkup.parse(fill(text, player, extra, true), slots.keySet()), slots);
    }

    private static Component build(List<StudioMarkup.Piece> pieces, Map<String, Component> slots) {
        MutableComponent out = Component.empty();
        for (StudioMarkup.Piece one : pieces) {
            MutableComponent part = switch (one.kind()) {
                case TEXT -> Component.literal(one.text());
                case SLOT -> Component.empty().append(slots.get(one.text()));
                case TRANSLATE -> Component.translatable(one.text());
                case KEYBIND -> Component.keybind(one.text());
            };
            out.append(part.withStyle(style(one.look())));
        }
        return out;
    }

    private static Style style(StudioMarkup.Look look) {
        Style out = Style.EMPTY.withBold(look.bold()).withItalic(look.italic()).withUnderlined(look.underlined())
                .withStrikethrough(look.strikethrough()).withObfuscated(look.obfuscated()).withInsertion(look.insertion());
        if (look.color() != null) {
            out = out.withColor(TextColor.fromRgb(look.color()));
        }
        if (look.hover() != null) {
            out = Bridge.hinted(out, build(look.hover(), Map.of()));
        }
        return look.click() == null ? out : Bridge.linked(out, look.click(), look.clickValue());
    }

    boolean allowed(ServerPlayer player, String permission) {
        if (permission.isBlank()) {
            return true;
        }
        Boolean given = luckPerms(player.getUUID(), permission);
        return given != null ? given : Bridge.operator(player);
    }

    private Boolean luckPerms(UUID player, String permission) {
        if (noPermissions) {
            return null;
        }
        try {
            Object api = Class.forName("net.luckperms.api.LuckPermsProvider").getMethod("get").invoke(null);
            Object users = Class.forName("net.luckperms.api.LuckPerms").getMethod("getUserManager").invoke(api);
            Object user = Class.forName("net.luckperms.api.model.user.UserManager").getMethod("getUser", UUID.class).invoke(users, player);
            if (user == null) {
                return null;
            }
            Object cached = Class.forName("net.luckperms.api.model.PermissionHolder").getMethod("getCachedData").invoke(user);
            Object data = Class.forName("net.luckperms.api.cacheddata.CachedDataManager").getMethod("getPermissionData").invoke(cached);
            Object answer = Class.forName("net.luckperms.api.cacheddata.CachedPermissionData").getMethod("checkPermission", String.class).invoke(data, permission);
            return switch (String.valueOf(answer).toUpperCase(Locale.ROOT)) {
                case "TRUE" -> true;
                case "FALSE" -> false;
                default -> null;
            };
        } catch (ClassNotFoundException | NoSuchMethodException | LinkageError missing) {
            noPermissions = true;
            return null;
        } catch (ReflectiveOperationException | RuntimeException failed) {
            return null;
        }
    }

    boolean shows(Map<String, Object> data, ServerPlayer player) {
        Map<String, Object> show = StudioData.object(data, "show");
        List<String> worlds = StudioData.filled(show, "worlds");
        if (!worlds.isEmpty() && worlds.stream().noneMatch(name -> named(Bridge.levelOf(player), name))) {
            return false;
        }
        return allowed(player, StudioData.text(show, "permission", ""));
    }

    static boolean named(ServerLevel level, String name) {
        return name.equals(ModParts.worldName(level)) || name.equals(Bridge.dimensionId(level));
    }

    ServerLevel level(String name) {
        for (ServerLevel one : server.getAllLevels()) {
            if (named(one, name)) {
                return one;
            }
        }
        return null;
    }

    Studio.Resource pick(List<Studio.Resource> resources, ServerPlayer player) {
        Studio.Resource best = null;
        int top = Integer.MIN_VALUE;
        for (Studio.Resource one : resources) {
            int priority = StudioData.number(one.data(), "priority", 0, -1000, 1000);
            if ((best == null || priority > top) && (player == null || shows(one.data(), player))) {
                best = one;
                top = priority;
            }
        }
        return best;
    }
}
