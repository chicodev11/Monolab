import React from "react";
import ReactDOM from "react-dom/client";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { applyCompact, readCompact } from "./lib/settings/density";
import { loadLanguage } from "./lib/i18n";
import { applyTextSize, textSize } from "./lib/settings/prefs";
import { watchDialogFocus } from "./lib/ui/dialogFocus";
import { watchPillMarks } from "./lib/ui/pillMarks";
import { watchWheelRows } from "./lib/ui/wheelRows";
import { watchIconMotion } from "./lib/ui/iconMotion";
import { watchMotion } from "./lib/ui/motion";

applyCompact(readCompact());
applyTextSize(textSize.read());
watchDialogFocus();
watchPillMarks();
watchWheelRows();
watchIconMotion();
watchMotion();

const sink = import.meta.env.DEV && window.location.hash === "#/dev/kitchen-sink";

void loadLanguage().finally(async () => {
  const [{ default: App }, KitchenSink] = await Promise.all([
    import("./App"),
    sink ? import("./dev/KitchenSink").then((module) => module.KitchenSink) : Promise.resolve(null),
  ]);
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ErrorBoundary>{sink && KitchenSink ? <KitchenSink /> : <App />}</ErrorBoundary>
    </React.StrictMode>,
  );
});
