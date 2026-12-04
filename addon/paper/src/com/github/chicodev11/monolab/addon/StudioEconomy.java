package com.github.chicodev11.monolab.addon;

import java.lang.reflect.Method;
import org.bukkit.Bukkit;
import org.bukkit.OfflinePlayer;
import org.bukkit.plugin.RegisteredServiceProvider;

final class StudioEconomy {
    private static final String ECONOMY = "net.milkbowl.vault.economy.Economy";

    private StudioEconomy() {}

    private static Object provider() {
        for (Class<?> service : Bukkit.getServicesManager().getKnownServices()) {
            if (ECONOMY.equals(service.getName())) {
                RegisteredServiceProvider<?> registration = Bukkit.getServicesManager().getRegistration(service);
                return registration == null ? null : registration.getProvider();
            }
        }
        return null;
    }

    static boolean ready() {
        return provider() != null;
    }

    static Double balance(OfflinePlayer player) {
        Object economy = provider();
        if (economy == null) {
            return null;
        }
        try {
            Method method = economy.getClass().getMethod("getBalance", OfflinePlayer.class);
            return ((Number) method.invoke(economy, player)).doubleValue();
        } catch (ReflectiveOperationException | RuntimeException error) {
            return null;
        }
    }

    static boolean change(OfflinePlayer player, double amount) {
        Object economy = provider();
        if (economy == null || amount == 0) {
            return economy != null;
        }
        try {
            Method method = economy.getClass().getMethod(amount < 0 ? "withdrawPlayer" : "depositPlayer", OfflinePlayer.class, double.class);
            Object response = method.invoke(economy, player, Math.abs(amount));
            Method success = response.getClass().getMethod("transactionSuccess");
            return Boolean.TRUE.equals(success.invoke(response));
        } catch (ReflectiveOperationException | RuntimeException error) {
            return false;
        }
    }
}
