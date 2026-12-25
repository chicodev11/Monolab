package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

final class StudioData {
    private StudioData() {}

    static String text(Map<String, Object> data, String key, String fallback) {
        return data.get(key) instanceof String one ? one : fallback;
    }

    static boolean has(Map<String, Object> data, String key) {
        return data.get(key) instanceof String;
    }

    static int number(Map<String, Object> data, String key, int fallback, int least, int most) {
        int read = data.get(key) instanceof Double one ? (int) Math.round(one) : fallback;
        return Math.max(least, Math.min(most, read));
    }

    static double decimal(Object value, double fallback) {
        if (value instanceof Double one) {
            return one;
        }
        Double parsed = value instanceof String text ? parse(text) : null;
        return parsed == null ? fallback : parsed;
    }

    static List<String> lines(Map<String, Object> data, String key) {
        List<String> out = new ArrayList<>();
        if (data.get(key) instanceof List<?> list) {
            for (Object one : list) {
                out.add(one instanceof String text ? text : "");
            }
        } else if (data.get(key) instanceof String one) {
            out.add(one);
        }
        return out;
    }

    static List<String> filled(Map<String, Object> data, String key) {
        List<String> out = lines(data, key);
        out.removeIf(String::isBlank);
        return out;
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> map(Object value) {
        return value instanceof Map<?, ?> one ? (Map<String, Object>) one : Map.of();
    }

    static Map<String, Object> object(Map<String, Object> data, String key) {
        return map(data.get(key));
    }

    static String scalar(Map<String, Object> data, String key, String fallback) {
        Object value = data.get(key);
        if (value instanceof String || value instanceof Double || value instanceof Boolean) {
            return show(value);
        }
        return fallback;
    }

    static String show(Object value) {
        if (value instanceof Double number && number == Math.rint(number) && Math.abs(number) < 1e15) {
            return String.valueOf(number.longValue());
        }
        return String.valueOf(value);
    }

    static Double parse(String text) {
        try {
            return Double.parseDouble(text.trim());
        } catch (RuntimeException notNumber) {
            return null;
        }
    }

    static boolean compare(Object left, String op, String right) {
        Double a = left instanceof Double number ? number : parse(String.valueOf(left));
        Double b = parse(right);
        if (a != null && b != null) {
            int order = Double.compare(a, b);
            return switch (op) {
                case "!=" -> order != 0;
                case ">" -> order > 0;
                case "<" -> order < 0;
                case ">=" -> order >= 0;
                case "<=" -> order <= 0;
                default -> order == 0;
            };
        }
        boolean same = String.valueOf(left == null ? "" : left).equalsIgnoreCase(right);
        return op.equals("!=") != same;
    }

    static Object change(Object was, String op, String value) {
        Double given = parse(value);
        if ("set".equals(op)) {
            return given != null ? given : value;
        }
        Double before = was instanceof Double number ? number : (was == null ? null : parse(String.valueOf(was)));
        double now = before == null ? 0 : before;
        double by = given == null ? 0 : given;
        return "subtract".equals(op) ? now - by : now + by;
    }
}
