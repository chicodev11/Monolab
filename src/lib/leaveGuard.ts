const holds = new Set<() => boolean>();

export function holdPage(ready: () => boolean) {
  holds.add(ready);
  return () => {
    holds.delete(ready);
  };
}

export function mayLeave() {
  return [...holds].every((ready) => ready());
}
