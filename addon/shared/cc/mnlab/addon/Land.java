package cc.mnlab.addon;

import java.util.List;
import java.util.function.Predicate;

interface Land<T> {
    interface World<T> {
        Land<T> find(String key);

        void apart(Runnable work);

        void every(Runnable work);

        void halt();
    }

    interface Shown {
        void at(String world, int x, int y, int z, String state);
    }

    record Spot(int x, int y, int z) {}

    record Twin<T>(int x, int y, int z, T state) {}

    String key();

    int bottom();

    int top();

    void at(int chunkX, int chunkZ, Runnable there, Runnable missing);

    T parse(String name);

    Predicate<T> filter(String name);

    String text(T state);

    String id(T state);

    boolean air(T state);

    Twin<T> twin(T state);

    T now(int x, int y, int z);

    byte[] save(int x, int y, int z);

    void put(int x, int y, int z, T state, byte[] nbt, boolean items) throws Exception;

    void mend(List<Spot> fresh, Shown shown);

    int goods(int x, int y, int z, String stack, int count);
}
