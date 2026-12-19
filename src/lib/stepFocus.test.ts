import { expect, test } from "vitest";
import { stepFocus } from "./stepFocus";

function press(box: HTMLElement, key: string) {
  stepFocus(new KeyboardEvent("keydown", { key, cancelable: true }), box);
  return document.activeElement?.textContent;
}

test("arrow keys walk a menu and skip disabled rows", () => {
  document.body.innerHTML = "<div><button>a</button><button disabled>b</button><button>c</button></div>";
  const box = document.body.firstElementChild as HTMLElement;
  expect(press(box, "ArrowDown")).toBe("a");
  expect(press(box, "ArrowDown")).toBe("c");
  expect(press(box, "ArrowDown")).toBe("a");
  expect(press(box, "End")).toBe("c");
  expect(press(box, "Home")).toBe("a");
});
