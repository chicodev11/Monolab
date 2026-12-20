type Linked = { fileName: string; enabled: boolean; ids: readonly string[]; needs: readonly string[] };

export function neededBy<T extends Linked>(all: readonly T[], going: readonly string[]): T[] {
  const stay = all.filter((one) => one.enabled && !going.includes(one.fileName));
  const kept = new Set(stay.flatMap((one) => one.ids));
  const lost = new Set(all.filter((one) => one.enabled && going.includes(one.fileName)).flatMap((one) => one.ids).filter((id) => !kept.has(id)));
  return stay.filter((one) => one.needs.some((id) => lost.has(id)));
}
