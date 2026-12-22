import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { modulePageFor, useModulePage, useWorkspaceModules } from "../hooks/useWorkspaceModules";
import type { ContentNode } from "../lib/api";
import { getModuleAddress, setModuleAddress } from "../lib/moduleAddress";
import { requestOpenFeature } from "../lib/featureRequest";
import type { DialogEntryContext, NoteCommandContext } from "../modules/types";

const dialog = vi.hoisted(() => vi.fn<(context: DialogEntryContext) => void>());
vi.mock("../modules", async original => ({
  ...await original<typeof import("../modules")>(),
  dialogEntryOf: () => ({ open: dialog }),
  noteCommandModule: () => "review",
}));

const pane = (id: string) => ({
  node: { id } as ContentNode, openModule: vi.fn(), openNote: vi.fn(), refresh: vi.fn(async () => {}),
});

it("settings and top bar use the active pane, pending dialogs and commands keep their original destination", () => {
  const first = pane("a"), second = pane("b");
  const { result, rerender, unmount } = renderHook(useWorkspaceModules, { initialProps: first });
  const topBar = result.current.openFeature;
  rerender(second);
  topBar("review");
  requestOpenFeature("capture");
  expect(second.openModule.mock.calls).toEqual([["review"], ["capture"]]);
  const run = vi.fn<(_: NoteCommandContext) => void>();
  result.current.runNoteCommand({ id: "study", label: "Review", keywords: [], run });
  result.current.openDialogEntry("add");
  rerender(first);
  const command = run.mock.calls[0][0];
  expect(command.node.id).toBe("b");
  command.open({ rootId: command.node.id });
  dialog.mock.calls[0][0].onOpenNode("added");
  expect(second.openModule).toHaveBeenLastCalledWith("review", { rootId: "b" });
  expect(second.openNote).toHaveBeenCalledWith("added");
  expect(first.openNote).not.toHaveBeenCalled();
  expect(first.openModule).not.toHaveBeenCalled();
  requestOpenFeature("review");
  expect(first.openModule).toHaveBeenCalledWith("review");
  unmount();
  requestOpenFeature("review");
  expect(first.openModule).toHaveBeenCalledOnce();
});

it("the first pane already has the same address as the second when it opens Review", () => {
  const opened = vi.fn(() => getModuleAddress());
  const { result, unmount } = renderHook(() => useModulePage(opened));
  try {
    const target = { page: "all" };
    act(() => result.current.openModule("review", target));
    const page = modulePageFor("review", target);
    expect(opened).toHaveBeenCalledWith(page.mode);
    expect(opened).toHaveReturnedWith(page.moduleAddress);
    expect(page.moduleAddress).toBe("all");
    act(() => {
      setModuleAddress("status");
      result.current.openModule("review");
    });
    expect(opened).toHaveLastReturnedWith("status");
  } finally {
    unmount();
    setModuleAddress(null);
  }
});
