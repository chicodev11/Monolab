import { afterEach, expect, it, vi } from "vitest";
import { restoreSpots, spotOf } from "./scrollSpots";

afterEach(() => {
  document.body.innerHTML = "";
});

it("names only scrollers of the page", () => {
  document.body.innerHTML = '<div class="workspace"><div class="instance-body x"></div><div class="console-output"></div></div><div class="other"></div>';
  const at = (name: string) => document.querySelector(name);
  expect(spotOf(at(".instance-body"))).toBe("instance-body");
  expect(spotOf(at(".console-output"))).toBeNull();
  expect(spotOf(at(".other"))).toBeNull();
});

it("waits for the page before scrolling back", async () => {
  restoreSpots({ "instance-body": 120 });
  await new Promise((done) => setTimeout(done, 60));
  document.body.innerHTML = '<div class="workspace"><div class="instance-body"></div></div>';
  const box = document.querySelector<HTMLElement>(".instance-body")!;
  await vi.waitFor(() => expect(box.scrollTop).toBe(120));
});

it("stops when the user acts first", async () => {
  restoreSpots({ "instance-body": 120 });
  window.dispatchEvent(new Event("wheel"));
  document.body.innerHTML = '<div class="workspace"><div class="instance-body"></div></div>';
  await new Promise((done) => setTimeout(done, 80));
  expect(document.querySelector<HTMLElement>(".instance-body")!.scrollTop).toBe(0);
});
