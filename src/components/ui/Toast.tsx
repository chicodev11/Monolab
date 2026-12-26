import { useEffect, useState } from "react";
import { copyText } from "../../lib/ui/copy";
import { tr } from "../../lib/i18n";
import { Icon } from "./Icon";

const COPIED_MS = 1200;

export function Toast({ text, kind, onClose }: { text: string; kind: "done" | "pending" | "error"; onClose: () => void }) {
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(0), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={`toast ${kind}`}
      role={kind === "error" ? "alert" : undefined}
      onClick={onClose}
      onContextMenu={(event) => {
        event.preventDefault();
        void copyText(text).then(
          () => setCopied((count) => count + 1),
          () => {},
        );
      }}
    >
      {copied ? (
        <Icon key="copied" name="check" className="copy-turn" />
      ) : kind === "pending" ? (
        <span className="toast-spin"><Icon name="refresh" /></span>
      ) : (
        <Icon name={kind === "error" ? "alert" : "check"} />
      )}
      <span className="toast-text">{copied ? tr("Copied") : text}</span>
    </button>
  );
}
