// The AI page: what is being answered and what finished today, stopping one, the states when there is nothing or no
// connection, and the tab another module adds (skills) only while that module is on.
import "../../test/helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentWork } from "@onden/contract";

const work = vi.hoisted(() => ({ rows: [] as AgentWork[], cancel: vi.fn(async (_path: string) => ({})) }));
vi.mock("../../lib/data", async (original) => ({
  ...(await original<typeof import("../../lib/data")>()),
  reads: { agentMentions: { work: async () => ({ sessions: work.rows }) } },
  onlineOperation: async (_key: string, _words: string, run: (submit: (path: string) => unknown) => unknown) => run((path: string) => work.cancel(path)),
}));
vi.mock("../skills/SkillsList", () => ({ default: () => <p>skill list</p> }));

import AiPage from "./AiPage";
import { resetAppState, setAppState } from "../../lib/appStore";
import { onNoteAiAsked } from "../../lib/notePhoneAi";
import { setModuleAddress } from "../../lib/moduleAddress";
import { stepLine, waitingLine } from "../../lib/noteChat";
import { ZH_TW_BOOT } from "../../lib/i18n.zh-TW.boot";
import { ZH_TW_LATE } from "../../lib/i18n.zh-TW.late";
import { AI_PAGE_ZH_TW } from "./strings.zh-TW";
import { modulePageFor } from "../../hooks/useWorkspaceModules";

const row = (over: Partial<AgentWork>): AgentWork => ({
  session_id: "s1", node_id: "n1", title: "讀書計畫", kind: "mention", block_id: "b1", status: "running", runtime: "mcp", fail_code: null,
  agent_name: "Claude", answerer_seen_at: null, created_at: new Date().toISOString(), finished_at: null, step: { what: "read", title: "講義" }, pending: null, ...over,
});
const modules = (list: string[]) => setAppState((s) => ({ data: { ...s.data, workspace: { ...s.data.workspace, modules: list } } }));
function open(online = true) {
  const onOpenNode = vi.fn();
  render(<AiPage online={online} target={null} onOpenNode={onOpenNode} onRefresh={() => {}} onImmersiveChange={() => {}} />);
  return { onOpenNode, user: userEvent.setup() };
}

beforeEach(() => { resetAppState(); work.rows = []; work.cancel.mockClear(); setModuleAddress(null); modules(["ai", "skills"]); });
afterEach(() => cleanup());

describe("AI page", () => {
  it("shows what is being answered with its step, and what finished today with what waits", async () => {
    work.rows = [row({}), row({ session_id: "s2", node_id: "n2", title: "週報", status: "completed", finished_at: new Date().toISOString(), step: null, pending: { count: 3, node_id: "n9" } })];
    const { onOpenNode, user } = open();
    const answering = await screen.findByRole("region", { name: "Answering now" });
    expect(within(answering).getByText("讀書計畫")).toBeTruthy();
    expect(within(answering).getByText("Reading “講義”…")).toBeTruthy();
    const done = screen.getByRole("region", { name: "Done today" });
    await user.click(within(done).getByRole("button", { name: "3 changes wait for you" }));
    expect(onOpenNode).toHaveBeenCalledWith("n9");
    await user.click(within(done).getByText("週報"));
    expect(onOpenNode).toHaveBeenCalledWith("n2");
  });

  it("asks for the note's AI conversation when a side-panel question is pressed; a mention only opens the note", async () => {
    work.rows = [row({ kind: "panel_chat", block_id: null }), row({ session_id: "s2", node_id: "n2", title: "週報" })];
    const asked = vi.fn();
    const stop = onNoteAiAsked(asked);
    const { onOpenNode, user } = open();
    await user.click(await screen.findByText("週報"));
    expect(asked).not.toHaveBeenCalled();
    await user.click(screen.getByText("讀書計畫"));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(onOpenNode.mock.calls).toEqual([["n2"], ["n1"]]);
    stop();
  });

  it("cancels an open request, and only an open one can be cancelled", async () => {
    work.rows = [row({}), row({ session_id: "s2", status: "completed", finished_at: new Date().toISOString(), step: null })];
    const { user } = open();
    const cancel = await screen.findAllByRole("button", { name: "Cancel" });
    expect(cancel).toHaveLength(1);
    await user.click(cancel[0]!);
    await waitFor(() => expect(work.cancel).toHaveBeenCalledWith("/api/agent-sessions/s1/cancel"));
  });

  it("says a failed request in words", async () => {
    work.rows = [row({ status: "failed", fail_code: "timed_out", finished_at: new Date().toISOString(), step: null })];
    open();
    expect(await screen.findByText("The AI didn't answer. Try again later.")).toBeTruthy();
    expect(screen.queryByText("timed_out")).toBeNull();
  });

  it("says when there is nothing, with a way to ask", async () => {
    const onOpenView = vi.fn();
    render(<AiPage online target={null} onOpenNode={() => {}} onOpenView={onOpenView} onRefresh={() => {}} onImmersiveChange={() => {}} />);
    expect(await screen.findByText("No AI is working now")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Ask from a note" }));
    expect(onOpenView).toHaveBeenCalledWith("notes");
  });

  it("shows the AI's mark only on what it is working on", async () => {
    const at = new Date().toISOString();
    work.rows = [
      row({ session_id: "a", title: "A" }),
      row({ session_id: "b", title: "B", status: "queued", step: null, answerer_seen_at: at }),
      row({ session_id: "c", title: "C", status: "completed", finished_at: at, step: null }),
      row({ session_id: "d", title: "D", status: "failed", fail_code: "timed_out", finished_at: at, step: null }),
    ];
    open();
    await screen.findByText("D");
    expect(["A", "B", "C", "D"].filter((title) => screen.getByText(title).closest("li")!.querySelector("svg"))).toEqual(["A"]);
  });

  it("has the Chinese words of every state, without the note's AI panel having been opened", () => {
    const now = Date.now();
    const at = new Date(now).toISOString();
    const long = new Date(now - 60_000).toISOString();
    const waits = (["running", "delivered", "queued"] as const).map((status) => waitingLine({ status, runtime: "mcp", created_at: at, answerer_seen_at: at }, now).text);
    const words = [
      ...waits,
      waitingLine({ status: "queued", runtime: "mcp", created_at: long, answerer_seen_at: at }, now).text,
      waitingLine({ status: "queued", runtime: "mcp", created_at: at, answerer_seen_at: null }, now).text,
      waitingLine({ status: "running", runtime: "api", created_at: at }, now).text,
      ...(["search", "write", "read"] as const).map((what) => stepLine({ what, title: null })),
    ];
    const known: Record<string, string> = { ...ZH_TW_BOOT, ...ZH_TW_LATE, ...AI_PAGE_ZH_TW };
    expect(new Set(words).size).toBe(words.length);
    expect(words.filter((word) => !known[word])).toEqual([]);
  });

  it("says it needs a connection when offline", async () => {
    open(false);
    expect(await screen.findByText("Connect to see what your AI is doing.")).toBeTruthy();
  });

  it("comes back to the tab the person was on (a note opened from it, then Back)", async () => {
    const { user } = open();
    await user.click(await screen.findByRole("tab", { name: "Skills" }));
    cleanup(); // the note opens in the page's place
    open();
    expect((await screen.findByRole("tab", { name: "Skills" })).getAttribute("aria-selected")).toBe("true");
  });

  it("opens on the tab another place asked for", () => {
    expect(modulePageFor("ai", { page: "skills" }).moduleAddress).toBe("skills");
  });

  it("has the skills tab only while skills is on", async () => {
    const { user } = open();
    await user.click(await screen.findByRole("tab", { name: "Skills" }));
    expect(await screen.findByText("skill list")).toBeTruthy();
    cleanup();
    modules(["ai"]);
    open();
    await screen.findByText("No AI is working now");
    expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toContain("Memory");
  });
});
