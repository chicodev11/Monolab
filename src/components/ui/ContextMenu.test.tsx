import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ContextMenu } from "./ContextMenu";
import { CopyIcon } from "./CopyIcon";
import { copyText } from "../../lib/ui/copy";

test("holding Shift swaps a row for its other action", async () => {
  const ask = vi.fn();
  const now = vi.fn();
  render(<ContextMenu x={0} y={0} onClose={() => {}} items={[{ label: "Delete", onSelect: ask, shift: { label: "Delete now", onSelect: now } }]} />);
  fireEvent.keyDown(window, { key: "Shift", shiftKey: true });
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete now" }));
  expect(now).toHaveBeenCalled();
  expect(ask).not.toHaveBeenCalled();
  fireEvent.keyUp(window, { key: "Shift" });
  expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
});

test("a row with a submenu opens it and runs the picked action", async () => {
  const user = userEvent.setup();
  const pick = vi.fn();
  const onClose = vi.fn();
  render(<ContextMenu x={0} y={0} onClose={onClose} items={[{ label: "Group", sub: [{ label: "Lobby", onSelect: pick }] }]} />);
  await user.click(screen.getByRole("menuitem", { name: "Group" }));
  expect(onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole("menuitem", { name: "Lobby" }));
  expect(pick).toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});

test("only the pressed copy button shows a check", async () => {
  const user = userEvent.setup();
  render(
    <>
      <button onClick={() => void copyText("a")}><CopyIcon />one</button>
      <button><CopyIcon />two</button>
    </>,
  );
  await user.click(screen.getByRole("button", { name: "one" }));
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "one" }).querySelector(".lucide-check")).toBeInTheDocument());
  expect(screen.getByRole("button", { name: "two" }).querySelector(".lucide-check")).not.toBeInTheDocument();
});
