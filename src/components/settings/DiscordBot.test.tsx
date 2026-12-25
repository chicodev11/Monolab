import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({ user: true, info: {} as unknown, sent: [] as unknown[][] }));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../lib/bridge", () => ({ listenTo: () => Promise.resolve(() => undefined), onWeb: false }));
vi.mock("../../lib/services", () => ({ useServices: () => ({}) }));
vi.mock("../../lib/ipc", () => ({
  commands: {
    accountState: () => Promise.resolve({ user: state.user ? { id: "u" } : null }),
    accountApi: (...args: unknown[]) => {
      state.sent.push(args);
      if (args[0] === "GET") return Promise.resolve(JSON.stringify(state.info));
      if (args[0] === "POST") return Promise.resolve(JSON.stringify({ code: "AB12CD34" }));
      return args[0] === "PATCH" ? Promise.reject(new Error('{"error":"slow_down"}')) : Promise.resolve("null");
    },
  },
}));

import { DiscordBot } from "./DiscordBot";

const servers = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta" },
];
const link = { channel: "9", guild: "1", serverId: "a", name: "Alpha", anyoneStart: false, here: true };

beforeEach(() => {
  state.user = true;
  state.sent.length = 0;
  state.info = { on: true, invite: "https://discord.com/x", links: [link] };
});

test("makes a code for a server without a channel", async () => {
  render(<DiscordBot servers={servers} onNotice={() => {}} onError={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: "Link a channel" }));
  expect(await screen.findByText("/link code:AB12CD34")).toBeInTheDocument();
  expect(JSON.parse(String(state.sent.at(-1)?.[2]))).toMatchObject({ serverId: "b", name: "Beta" });
});

test("unlinks, and says why a change failed", async () => {
  const onError = vi.fn();
  const onNotice = vi.fn();
  render(<DiscordBot servers={servers} onNotice={onNotice} onError={onError} />);
  await userEvent.click(await screen.findByRole("checkbox"));
  await waitFor(() => expect(onError).toHaveBeenCalledWith("Too many changes. Wait a minute and try again."));
  await userEvent.click(screen.getByRole("button", { name: "Unlink" }));
  await waitFor(() => expect(onNotice).toHaveBeenCalled());
  expect(state.sent.at(-1)?.slice(0, 2)).toEqual(["DELETE", "/v2/me/discord/9"]);
});

test("stays hidden while the bot is off", async () => {
  state.info = { on: false, invite: null, links: [] };
  const { container } = render(<DiscordBot servers={servers} onNotice={() => {}} onError={() => {}} />);
  await waitFor(() => expect(state.sent).toHaveLength(1));
  expect(container).toBeEmptyDOMElement();
});
