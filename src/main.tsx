import React from "react";
import ReactDOM from "react-dom/client";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { applyCompact, readCompact } from "./lib/density";
import { loadLanguage } from "./lib/i18n";
import { watchDialogFocus } from "./lib/dialogFocus";
import { watchPillMarks } from "./lib/pillMarks";
import { watchWheelRows } from "./lib/wheelRows";
import { watchIconMotion } from "./lib/iconMotion";
import { watchMotion } from "./lib/motion";

applyCompact(readCompact());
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
