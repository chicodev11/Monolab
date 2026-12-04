package com.github.chicodev11.monolab.addon;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;

final class StudioAnnouncements {
    static final List<String> SCHEDULES = List.of("every", "daily", "after-start", "after-join");
    static final List<String> DAYS = List.of("mon", "tue", "wed", "thu", "fri", "sat", "sun");
    private static final int DAY = 24 * 60 * 60;

    private StudioAnnouncements() {
    }

    static String schedule(Map<String, Object> data) {
        String given = StudioText.text(data, "schedule", "every").trim().toLowerCase(Locale.ROOT);
        return SCHEDULES.contains(given) ? given : "every";
    }

    static int everySeconds(Map<String, Object> data) {
        return StudioText.number(data, "everySeconds", 300, 10, DAY);
    }

    static int delaySeconds(Map<String, Object> data) {
        return StudioText.number(data, "delaySeconds", 60, 0, DAY);
    }

    static int repeatSeconds(Map<String, Object> data) {
        int read = StudioText.number(data, "repeatSeconds", 0, 0, DAY);
        return read == 0 ? 0 : Math.max(10, read);
    }

    static String clock(String text) {
        String trimmed = text.trim();
        int colon = trimmed.indexOf(':');
        if (colon < 1 || colon > 2 || trimmed.length() - colon - 1 != 2) {
            return null;
        }
        String hour = trimmed.substring(0, colon);
        String minute = trimmed.substring(colon + 1);
        if (!(hour + minute).chars().allMatch(one -> one >= '0' && one <= '9')) {
            return null;
        }
        int h = Integer.parseInt(hour);
        int m = Integer.parseInt(minute);
        return h < 24 && m < 60 ? String.format("%02d:%02d", h, m) : null;
    }

    static List<String> times(Map<String, Object> data) {
        TreeSet<String> out = new TreeSet<>();
        for (String one : StudioText.lines(data, "times")) {
            String read = clock(one);
            if (read != null) {
                out.add(read);
            }
        }
        return new ArrayList<>(out);
    }

    static List<String> days(Map<String, Object> data) {
        List<String> picked = new ArrayList<>();
        for (String one : StudioText.lines(data, "days")) {
            picked.add(one.trim().toLowerCase(Locale.ROOT));
        }
        List<String> out = new ArrayList<>();
        for (String day : DAYS) {
            if (picked.stream().anyMatch(one -> one.startsWith(day))) {
                out.add(day);
            }
        }
        return out;
    }

    static boolean dailyDue(Map<String, Object> data, String minute, String day) {
        List<String> days = days(data);
        return (days.isEmpty() || days.contains(day)) && times(data).contains(minute);
    }

    static String problem(Map<String, Object> data) {
        if (data.get("schedule") instanceof String given && !SCHEDULES.contains(given.trim().toLowerCase(Locale.ROOT))) {
            return "\"schedule\" must be one of: " + String.join(", ", SCHEDULES) + ".";
        }
        if (schedule(data).equals("daily")) {
            List<String> given = StudioText.lines(data, "times");
            if (given.stream().anyMatch(one -> clock(one) == null)) {
                return "\"times\" must be 24-hour clock times like 08:00.";
            }
            if (times(data).isEmpty()) {
                return "Add at least one time.";
            }
            for (String one : StudioText.lines(data, "days")) {
                String read = one.trim().toLowerCase(Locale.ROOT);
                if (DAYS.stream().noneMatch(read::startsWith)) {
                    return "\"days\" must be some of: " + String.join(", ", DAYS) + ".";
                }
            }
        }
        return null;
    }
}
