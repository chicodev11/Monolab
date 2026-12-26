import { tr } from "../../lib/i18n";
import { useShift } from "../../lib/ui/useShift";
import { Icon } from "./Icon";

export function TrashButton({ onTrash }: { onTrash: (sure: boolean) => void }) {
  const shift = useShift();
  const label = shift ? tr("Move to trash without asking") : tr("Move to trash");
  return (
    <button
      type="button"
      className={`icon-button${shift ? " danger" : ""}`}
      aria-label={label}
      data-tip={shift ? label : `${label}\n${tr("Hold Shift to skip the question")}`}
      onClick={(event) => onTrash(event.shiftKey)}
    >
      <Icon name={shift ? "alert" : "trash"} />
    </button>
  );
}
