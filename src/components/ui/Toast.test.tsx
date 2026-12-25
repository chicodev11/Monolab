import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Toast } from "./Toast";

it("copies its text on a right click and closes on a click", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const close = vi.fn();
  render(<Toast text="It broke" kind="error" onClose={close} />);
  await act(async () => {
    expect(fireEvent.contextMenu(screen.getByRole("alert"))).toBe(false);
  });
  expect(writeText).toHaveBeenCalledWith("It broke");
  expect(screen.getByText("Copied")).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("alert"));
  expect(close).toHaveBeenCalled();
});
