export function realmFolder(dimension: string): string {
  if (dimension.endsWith("the_nether")) return "w_nether";
  if (dimension.endsWith("the_end")) return "w_the_end";
  return "w";
}

export function inRealm(world: string | null | undefined, realm: string): boolean {
  const name = world ?? "";
  if (name.endsWith("_nether")) return realm === "nether";
  if (name.endsWith("_the_end")) return realm === "end";
  if (name.includes(":")) return realm === name.toLowerCase().replace(/[:/]/g, ".");
  return realm === "overworld";
}
