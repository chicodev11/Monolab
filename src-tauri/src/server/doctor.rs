pub fn harmless(low: &str) -> bool {
    low.contains("oshi")
        || low.contains("com.sun.jna")
        || low.contains("perflib")
        || low.contains("net.minecraft.systemreport")
        || low.contains("crashreport.preload")
        || low.contains("failed to get system info for")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_the_windows_counter_noise() {
        for line in [
            "[oshi.driver.windows.registry.HkeyPerformanceDataUtil] Unable to locate English counter names in registry Perflib 009",
            "com.sun.jna.platform.win32.Win32Exception: The parameter is incorrect.",
            "Failed to get system info for Process Loads",
            "java.lang.NullPointerException: Cannot invoke \"oshi.software.os.OSProcess.getUserTime()\" because \"process\" is null",
            "	at com.sun.jna.platform.win32.Advapi32Util.registryGetStringArray(Advapi32Util.java:921)",
            "	at oshi.driver.windows.registry.HkeyPerformanceDataUtil.<clinit>(HkeyPerformanceDataUtil.java:51)",
            "	at net.minecraft.CrashReport.preload(CrashReport.java:240)",
        ] {
            let low = line.to_ascii_lowercase();
            assert!(harmless(&low), "this line should be skipped: {line}");
        }
        let frame = "	at net.minecraft.server.MinecraftServer.tickServer(MinecraftServer.java:1620)".to_ascii_lowercase();
        assert!(!harmless(&frame));
        assert!(!harmless("java.lang.outofmemoryerror: java heap space"));
        assert!(!harmless("[error]: **** failed to bind to port!"));
    }

    #[test]
    fn covers_the_whole_oshi_block() {
        let block = [
            "[13:41:46 ERROR]: [oshi.driver.windows.registry.HkeyPerformanceDataUtil] Unable to locate English counter names in registry Perflib 009. Counters may need to be rebuilt: ",
            "com.sun.jna.platform.win32.Win32Exception: The parameter is incorrect.",
            "[13:41:46 WARN]: [oshi.util.platform.windows.PerfCounterQuery] Unable to locate English counter names in registry Perflib 009. Assuming English counters. Error 0x80070057.",
            "[13:41:46 WARN]: Failed to get system info for Process Loads",
            "java.lang.NullPointerException: Cannot invoke \"oshi.software.os.OSProcess.getUserTime()\" because \"process\" is null",
            "[13:41:46 WARN]: Failed to get system info for Process Virtual Size (MiB)",
            "[13:41:46 WARN]: Failed to get system info for Process Resident Size (MiB)",
        ];
        for line in block {
            assert!(harmless(&line.to_ascii_lowercase()), "this line leaks through: {line}");
        }
        for line in [
            "	at com.sun.jna.platform.win32.Advapi32Util.registryGetStringArray(Advapi32Util.java:921)",
            "	at oshi.software.os.OperatingSystem.getCurrentProcess(OperatingSystem.java:246)",
            "	at net.minecraft.SystemReport.putSoftware(SystemReport.java:115)",
            "	at net.minecraft.CrashReport.preload(CrashReport.java:240)",
        ] {
            assert!(harmless(&line.to_ascii_lowercase()), "stack line: {line}");
        }
        assert!(!harmless("	at java.base/java.lang.thread.run(thread.java:1474)"));
    }
}
