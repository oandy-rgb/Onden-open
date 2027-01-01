// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { describe, it, expect } from "vitest";
import { render, screen, act } from "@testing-library/react";
import NodeInspector from "../components/NodeInspector";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { resetAppState } from "../lib/appStore";
import { openNoteAi } from "../lib/notePhoneAi";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";

await loadNoteFunctionModules();
await import("../components/infoAi");

const node: ContentNode = { id: "n1", title: "Note", slug: "note", markdown: "", node_type: "content", source_type: "manual", updated_at: "2026-06-02T00:00:00Z" };

describe("the info panel when another page asks for a note's AI conversation", () => {
  it("shows the AI tab, and the person's own pick still works after", async () => {
    resetAppState({ data: { ...noWorkspaceData, nodes: [node] }, online: true });
    render(<NodeInspector node={node} onSelectNode={() => {}} onTagsChanged={() => {}} />);
    const ai = () => screen.getAllByRole("tab")[1];
    expect(ai().getAttribute("aria-selected")).toBe("false");
    await act(async () => openNoteAi(node.id));
    expect(ai().getAttribute("aria-selected")).toBe("true");
    await act(async () => screen.getAllByRole("tab")[0].click());
    expect(ai().getAttribute("aria-selected")).toBe("false");
  });
});
