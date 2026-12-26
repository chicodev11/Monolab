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

test("typing jumps to the row that starts with those letters", () => {
  document.body.innerHTML = "<div><button>Open</button><button>Restart</button><button>Rename</button><button disabled>Ready</button></div>";
  const box = document.body.firstElementChild as HTMLElement;
  expect(press(box, "r")).toBe("Restart");
  expect(press(box, "r")).toBe("Rename");
  expect(press(box, "r")).toBe("Restart");
  expect(press(box, "o")).toBe("Restart");
});

test("a submenu keeps its own rows", () => {
  document.body.innerHTML = "<div><button>a</button><div data-sub><button>x</button><button>y</button></div><button>b</button></div>";
  const box = document.body.firstElementChild as HTMLElement;
  expect(press(box, "ArrowDown")).toBe("a");
  expect(press(box, "ArrowDown")).toBe("b");
  expect(press(box.querySelector("[data-sub]") as HTMLElement, "ArrowDown")).toBe("x");
});
