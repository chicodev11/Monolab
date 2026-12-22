import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DraftText, NumberInput } from "./StudioInputs";
import { enchantsFrom, layersFrom, layersText, namesFrom, pairsText, pipeLines, rulesFrom, tidyNames, typedNumber } from "./studioDraft";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;
beforeEach(() => {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});

function type(text: string) {
  const field = box.querySelector("input, textarea") as HTMLInputElement;
  const proto = field.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}
const leave = (field: HTMLElement) => act(() => void field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));

describe("number boxes", () => {
  let seen: number[] = [];
  let emptied = 0;
  function Box({ start = 20, optional = false }: { start?: number; optional?: boolean }) {
    const [value, setValue] = useState<number | undefined>(start);
    return (
      <NumberInput
        value={value}
        least={10}
        most={100}
        whole
        onChange={(next) => {
          seen.push(next);
          setValue(next);
        }}
        onEmpty={
          optional
            ? () => {
                emptied += 1;
                setValue(undefined);
              }
            : undefined
        }
      />
    );
  }
  beforeEach(() => {
    seen = [];
    emptied = 0;
  });

  it("lets a number be typed digit by digit past the lowest value", () => {
    act(() => root.render(<Box />));
    type("");
    type("3");
    const field = type("30");
    expect(field.value).toBe("30");
    expect(seen).toEqual([30]);
  });
  it("pulls a number back into range on leaving", () => {
    act(() => root.render(<Box />));
    const field = type("3");
    expect(seen).toEqual([]);
    leave(field);
    expect(seen).toEqual([10]);
    expect(field.value).toBe("10");
  });
  it("puts the old number back when left empty", () => {
    act(() => root.render(<Box />));
    const field = type("");
    leave(field);
    expect(field.value).toBe("20");
    expect(seen).toEqual([]);
  });
  it("can be emptied when that is allowed", () => {
    act(() => root.render(<Box optional />));
    expect(type("").value).toBe("");
    expect(emptied).toBe(1);
  });
});

describe("text that is read into a list", () => {
  function Names() {
    const [names, setNames] = useState(["world"]);
    return <DraftText text={names.join(", ")} tidy={tidyNames} onText={(typed) => setNames(namesFrom(typed))} />;
  }
  function Pairs() {
    const [pairs, setPairs] = useState<Record<string, number>>({ sharpness: 5 });
    return <DraftText rows={2} text={pairsText(pairs)} tidy={(typed) => pairsText(enchantsFrom(typed))} onText={(typed) => setPairs(enchantsFrom(typed))} />;
  }
  it("keeps the comma and space while typing", () => {
    act(() => root.render(<Names />));
    expect(type("world,").value).toBe("world,");
    expect(type("world, ").value).toBe("world, ");
    const field = type("world, nether, ");
    leave(field);
    expect(field.value).toBe("world, nether");
  });
  it("keeps a new line while typing", () => {
    act(() => root.render(<Pairs />));
    expect(type("sharpness 5\n").value).toBe("sharpness 5\n");
    expect(type("sharpness 5\nlooting ").value).toBe("sharpness 5\nlooting ");
  });
});

describe("reading", () => {
  it("knows when a number fits", () => {
    expect(typedNumber("", {})).toBeNull();
    expect(typedNumber("5", { least: 10 })).toEqual({ value: 10, fits: false });
    expect(typedNumber("2.4", { whole: true })).toEqual({ value: 2, fits: true });
  });
  it("reads layers, rules and lines", () => {
    expect(layersFrom("bedrock\ndirt 2\n")).toEqual([{ block: "bedrock", height: 1 }, { block: "dirt", height: 2 }]);
    expect(layersText(layersFrom("dirt 2"))).toBe("dirt 2");
    expect(rulesFrom("a true\nb 3\nc x")).toEqual({ a: true, b: 3, c: "x" });
    expect(pipeLines("Click me | now")).toEqual(["Click me", "now"]);
  });
});
