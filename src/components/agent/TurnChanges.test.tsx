import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { FileChange } from "../../lib/agent/turnChanges";
import { TurnChanges } from "./TurnChanges";

const files = (count: number): FileChange[] =>
  Array.from({ length: count }, (_, at) => ({ path: `plugins/file${at}.yml`, added: 1, removed: 0, exact: true, changes: [] }));
const names = () => screen.getAllByText(/^file\d+\.yml$/).length;

it("folds a long list and opens it again", () => {
  render(<TurnChanges files={files(8)} server="a" />);
  expect(names()).toBe(3);
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  expect(names()).toBe(8);
  fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(names()).toBe(3);
});

it("shows a short list whole", () => {
  render(<TurnChanges files={files(4)} server="a" />);
  expect(names()).toBe(4);
  expect(screen.queryByRole("button", { name: "More" })).toBeNull();
});
