import type { AddonStatus } from "../../lib/bindings";
import { tr } from "../../lib/i18n";

export function tpsEmpty(addon: AddonStatus | null | undefined): string | undefined {
  if (!addon || addon.installed) return undefined;
  if (!addon.supported) return tr("TPS can't be shown here, because the Monolab add-on doesn't run on this server.");
  return tr("The TPS graph needs the Monolab add-on. Install it to start recording.");
}
