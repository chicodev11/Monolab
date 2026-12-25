const KEY = "monolab.serverInstance";

function read(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return raw && typeof raw === "object" ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const linkedInstance = (serverId: string) => read()[serverId] ?? "";

export function linkInstance(serverId: string, instance: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...read(), [serverId]: instance }));
  } catch {
    return;
  }
}
