export const isFullPath = (path: string) => /^([a-zA-Z]:[\\/]|[\\/])/.test(path);

export function joinPath(root: string, path: string): string {
  const slash = root.includes("\\") ? "\\" : "/";
  const inside = path.split(/[\\/]/).filter(Boolean).join(slash);
  const base = root.replace(/[\\/]+$/, "");
  return inside ? base + slash + inside : base;
}

export const fixSlashes = (path: string) => (/^[a-zA-Z]:/.test(path) ? path.replaceAll("/", "\\") : path);
