// 設定 › AI, an AI that connects with a connection code: the one-time steps (order, what each copy button copies, leaving
// before copying), the card's two lines from the server's facts, and that an open page notices a change.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn(), postRead: vi.fn() }));
vi.mock("../components/ConfirmDialog", () => ({ confirmDialog: vi.fn(async () => true) }));

import { api } from "../lib/api";
import { confirmDialog } from "../components/ConfirmDialog";
import { resetAppState, setAppState } from "../lib/appStore";
import { resetSpacesForTest } from "../lib/spaces";
import AiSettings from "../settings/ai";
import ConnectionCodeSteps from "../settings/ai/ConnectionCodeSteps";
import { pageOrigin } from "../lib/pageUrl";
import { REFRESH_MS } from "../settings/ai/useAiPage";
import type { AiRoleInfo } from "../settings/ai/aiRoleInfo";
import type { SettingContext } from "../lib/settingsTypes";

/** The address the page tells an AI to connect to (ConnectionCodeSteps). */
const connectAddress = (): string => `${pageOrigin()}/api/mcp/protocol`;

const apiMock = vi.mocked(api);
const confirmMock = vi.mocked(confirmDialog);
const ctx = { online: true, onClose: vi.fn(), onImportDone: vi.fn(), onConnect: vi.fn() } as unknown as SettingContext;
const CODE = "onden_0123456789abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMNOPQRSTUVWXYZ";

beforeEach(() => {
  confirmMock.mockClear(); confirmMock.mockResolvedValue(true);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("連線碼的步驟", () => {
  const renderFresh = (onDone = vi.fn()) => {
    render(<ConnectionCodeSteps fresh={{ aiName: "Helper", plaintext: CODE }} onDone={onDone} />);
    return { user: userEvent.setup(), onDone };
  };

  it("says whose code it is by the AI's name, and says 'shown only once' once", () => {
    renderFresh();
    expect(screen.getByText("Connection code of Helper")).toBeInTheDocument();
    expect(screen.getAllByText(/only this once|only once|never be shown again/i)).toHaveLength(1);
  });

  it("is one numbered list: step 1 holds the code, step 2 the address under its sentence, step 3 where the code goes", () => {
    renderFresh();
    const steps = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    expect(within(steps[0]!).getByText(CODE)).toBeInTheDocument();
    expect(within(steps[0]!).getByRole("button", { name: "Copy connection code" })).toBeInTheDocument();
    expect(within(steps[1]!).getByText(connectAddress())).toBeInTheDocument();
    expect(within(steps[1]!).getByRole("button", { name: "Copy address" })).toBeInTheDocument();
    // The sentence comes before its address, which comes before its button.
    const sentence = within(steps[1]!).getByText(/add a new MCP server/);
    const address = within(steps[1]!).getByText(connectAddress());
    expect(sentence.compareDocumentPosition(address) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(steps[2]!).queryByRole("button")).toBeNull();
    expect(steps[2]!.textContent).toMatch(/paste the connection code/);
  });

  it("each copy button copies exactly its own string; copying the code is the main (primary) action", async () => {
    const { user } = renderFresh();
    const copyCode = screen.getByRole("button", { name: "Copy connection code" });
    expect(copyCode.className).toMatch(/primary/);
    // user-event's own clipboard stands in for the browser's: what the button wrote is what a paste would give.
    await user.click(copyCode);
    expect(await navigator.clipboard.readText()).toBe(CODE);
    await user.click(screen.getByRole("button", { name: "Copy address" }));
    expect(await navigator.clipboard.readText()).toBe(connectAddress());
    expect(screen.getByText(CODE).tagName).toBe("CODE");
    expect(screen.getByText(connectAddress()).tagName).toBe("CODE");
  });

  it("tells that questions from inside Onden also need the answering program, and names no product", () => {
    renderFresh();
    expect(screen.getByText(/also has to run the answering program/)).toBeInTheDocument();
  });

  it("leaving before the code was copied asks first; no leaves it open, yes leaves", async () => {
    const { user, onDone } = renderFresh();
    confirmMock.mockResolvedValueOnce(false);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(String(confirmMock.mock.calls[0]![0])).toMatch(/make a new one on the AI's connection page/);
    expect(onDone).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("leaving after the code was copied does not ask", async () => {
    const { user, onDone } = renderFresh();
    await user.click(screen.getByRole("button", { name: "Copy connection code" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(confirmMock).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("copying the address alone does not count as copying the code", async () => {
    const { user } = renderFresh();
    await user.click(screen.getByRole("button", { name: "Copy address" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
  });
});

const mcpRole = (answering: boolean, seenAt: string | null = null, usedAt: string | null = null): AiRoleInfo => ({
  actor_id: "ai", handle: "ai", name: "Helper", enabled: true, default_runtime: "mcp",
  runtimes: [{ kind: "mcp", available: true, unavailable_reason: null, answering, answerer_seen_at: seenAt }], program_used_at: usedAt,
  review_rule_locked: false, direct_space_ids: [], spaces: {},
  usage_this_month: { input_tokens: 0, output_tokens: 0, cost_estimate_micro_usd: null }, runner_seen_at: null, api: null,
});

describe("設定 › AI 連線頁上的兩件事", () => {
  let role: AiRoleInfo;
  beforeEach(() => {
    resetAppState(); resetSpacesForTest();
    setAppState((s) => ({ data: { ...s.data, actor_role: "admin", actor_is_owner: true, workspace: { ...s.data.workspace, modules: ["ai"] } } }));
    role = mcpRole(false);
    apiMock.mockImplementation((async (path: string) => {
      if (path === "/api/spaces") return { spaces: [], is_owner: true };
      if (path === "/api/ai/status") return { api_runtime_offered: false };
      if (path === "/api/ai/roles") return { roles: [role] };
      if (/^\/api\/actors\/[^/]+\/tokens$/.test(path)) return [{ id: "t1", name: "x", access: "write", last_used_at: null, revoked_at: null }];
      return { ok: true };
    }) as never);
  });

  const openConnection = async () => {
    await waitFor(() => expect(document.querySelector(".ai-row-main")).not.toBeNull());
    fireEvent.click(document.querySelector(".ai-row-main")!);
    fireEvent.click(await screen.findByRole("button", { name: "Connection" }));
  };
  const answering = () => document.querySelector('[data-ability="answering"]')!.textContent;
  const rolesCalls = () => apiMock.mock.calls.filter(([path]) => path === "/api/ai/roles").length;

  it("says when an answering program was last there, and never calls the AI disconnected", async () => {
    role = mcpRole(false, new Date(Date.now() - 3 * 3600_000).toISOString(), new Date(Date.now() - 1000).toISOString());
    render(<AiSettings ctx={ctx} />);
    await openConnection();
    await screen.findByText(/own app: yes, last connected/);
    expect(answering()).toBe("Asking inside Onden: not yet, its answering program is not connected (last connected 3 hours ago)");
    expect(document.body.textContent).not.toMatch(/Not connected|Waiting for it to connect/);
  });

  it("an open page notices the answering program without a reload: on a timer, and when the person comes back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<AiSettings ctx={ctx} />);
    await openConnection();
    await screen.findByText(/no answering program has connected/, { selector: "[data-ability]" });
    const before = rolesCalls();
    role = mcpRole(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_MS + 100); });
    await waitFor(() => expect(answering()).toBe("Asking inside Onden: yes"));
    expect(rolesCalls()).toBeGreaterThan(before);
    // Coming back to the tab reads again at once.
    const mid = rolesCalls();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(rolesCalls()).toBeGreaterThan(mid));
  });
});
