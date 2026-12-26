type Named = { id: string; name: string; core: string };

const lettersOf = (name: string) => [...name.replace(/[\s_\-.[\]()]+/g, "")];

export function railMarks(servers: readonly Named[], pictured: (id: string) => boolean): Map<string, string> {
  const plain = servers.filter((one) => !pictured(one.id));
  const marks = new Map<string, string>();
  for (const one of plain) {
    if (!plain.some((other) => other.id !== one.id && other.core === one.core)) continue;
    const letters = lettersOf(one.name);
    if (!letters.length) continue;
    const start = letters.slice(0, 2).join("");
    const rivals = plain.filter((other) => other.id !== one.id && lettersOf(other.name).slice(0, 2).join("") === start).map((other) => lettersOf(other.name));
    const apart = Math.max(0, ...rivals.map((other) => letters.findIndex((letter, at) => letter !== other[at])));
    marks.set(one.id, (apart > 1 ? letters[0] + letters[apart] : start).toUpperCase());
  }
  return marks;
}
