import type { AddonStatus } from "../../lib/bindings";
import { tr } from "../../lib/i18n";

export function tpsEmpty(addon: AddonStatus | null | undefined, quiet = false): string | undefined {
  if (!addon) return undefined;
  if (addon.installed) return quiet ? tr("No data from the add-on yet. An empty server pauses, so this fills in once someone joins.") : undefined;
  if (!addon.supported) return tr("TPS can't be shown here, because the Monolab add-on doesn't run on this server.");
  return tr("The TPS graph needs the Monolab add-on. Install it to start recording.");
}
