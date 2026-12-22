import { useState } from "react";
import { typedNumber, within, type Limits } from "./studioDraft";

type Draft = { text: string; kept: string };

function useDraft(shown: string) {
  const [draft, setDraft] = useState<Draft | null>(null);
  return { text: draft && draft.kept === shown ? draft.text : shown, type: (text: string, kept: string) => setDraft({ text, kept }), drop: () => setDraft(null) };
}

export function NumberInput({ value, least, most, whole, step, placeholder, label, onChange, onEmpty }: Limits & { value: number | undefined; step?: number | "any"; placeholder?: string; label?: string; onChange: (next: number) => void; onEmpty?: () => void }) {
  const shown = value === undefined ? "" : String(value);
  const draft = useDraft(shown);
  const limits = { least, most, whole };
  return (
    <input
      type="number"
      min={least}
      max={most}
      step={step ?? (whole ? 1 : "any")}
      placeholder={placeholder}
      aria-label={label}
      value={draft.text}
      onChange={(event) => {
        const raw = event.target.value;
        const read = typedNumber(raw, limits);
        if (read?.fits) {
          draft.type(raw, String(read.value));
          onChange(read.value);
        } else if (!raw && onEmpty && !event.target.validity?.badInput) {
          draft.type(raw, "");
          onEmpty();
        } else draft.type(raw, shown);
      }}
      onBlur={(event) => {
        const read = typedNumber(event.target.value, limits);
        if (read && !read.fits) onChange(within(read.value, limits));
        draft.drop();
      }}
    />
  );
}

export function DraftText({ text, tidy, onText, rows, placeholder }: { text: string; tidy: (text: string) => string; onText: (text: string) => void; rows?: number; placeholder?: string }) {
  const draft = useDraft(text);
  const shared = {
    value: draft.text,
    placeholder,
    spellCheck: false,
    onChange: (event: { target: { value: string } }) => {
      draft.type(event.target.value, tidy(event.target.value));
      onText(event.target.value);
    },
    onBlur: draft.drop,
  };
  return rows ? <textarea rows={rows} {...shared} /> : <input {...shared} />;
}
