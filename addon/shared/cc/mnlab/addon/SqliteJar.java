package cc.mnlab.addon;

import java.io.IOException;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.Driver;
import java.sql.SQLException;
import java.util.Properties;

final class SqliteJar implements HistoryStore.Source {
    private final Path jar;
    private Driver driver;

    SqliteJar(Path folder) {
        jar = folder.resolve("lib").resolve("sqlite.jar");
    }

    @Override
    @SuppressWarnings("resource")
    public synchronized Connection open(String url) throws SQLException, ReflectiveOperationException, IOException {
        if (driver == null) {
            if (!Files.isRegularFile(jar)) {
                throw new NoSuchFileException(jar.toString(), null, "Install the Monolab add-on again from the app, then restart the server");
            }
            ClassLoader loader = new URLClassLoader(new URL[] {jar.toUri().toURL()}, ClassLoader.getPlatformClassLoader());
            driver = (Driver) loader.loadClass("org.sqlite.JDBC").getConstructor().newInstance();
        }
        return driver.connect(url, new Properties());
    }
}
