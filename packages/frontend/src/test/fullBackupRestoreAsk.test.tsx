// Restoring a full backup: what the confirm box says (the space and numbers on the screen), and that each ask to start a
// restore carries its own Idempotency-Key (the server's one-job-per-upload is what stops a second restore).
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SettingContext } from "../lib/settingsTypes";
import { openStep } from "./helpers/openStep";

const sent = vi.hoisted(() => ({ keys: [] as string[] }));
const confirm = vi.hoisted(() => vi.fn(async () => false));
vi.mock("../components/ConfirmDialog", () => ({ confirmDialog: confirm }));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  api: vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/apply")) {
      sent.keys.push(new Headers(init?.headers).get("Idempotency-Key") ?? "");
      return { job: { id: "j", status: "done", error: null } };
    }
    if (path.includes("mode=workspace")) return { refusal: "workspace_not_new" };
    return {
      refusal: null, target: { id: "s-personal", name: "personal", kind: "personal", notes: 0 }, holds_history: false, move: null, conflicts: [], title_clashes: [],
      counts: { notes_new: 38, notes_new_deleted: 0, notes_unchanged: 0, notes_conflict: 0, notes_in_history: 0, notes_new_id: 0, notes_second_copy: 0, tasks: 6, tags_existing: 0, tags_new: 0, attachments_new: 0, attachments_existing: 0 },
    };
  }),
  apiFetch: vi.fn(async () => new Response(JSON.stringify({ upload_id: "u-1", bytes: 3, manifest: { format: "onden-backup", created_at: "2026-10-18T10:00:00Z", counts: {} } }))),
}));
vi.mock("../lib/data/backupLimits", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data/backupLimits")>()), backupLimits: { restoreLimitBytes: async () => 1024, downloadBytes: async () => null } }));
vi.mock("../lib/spaces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/spaces")>()),
  useSpaces: () => ({ loaded: true, spaces: [{ id: "s-personal", name: "personal", kind: "personal", is_default: false, owner_actor_id: "me", capabilities: {}, permission: "edit", can_manage: true }] }),
}));

import { backupRestore } from "../lib/data";
import { FullBackupRestore } from "../settings/FullBackupSetting";

const ctx: SettingContext = { online: true, onClose: vi.fn(), onImportDone: vi.fn(), onConnect: vi.fn() };

describe("asking to restore a full backup", () => {
  it("names the space as the picker does and repeats the preview's numbers", async () => {
    const user = userEvent.setup();
    render(<FullBackupRestore ctx={ctx} />);
    await openStep("Restore from a backup");
    await user.upload(screen.getByLabelText(/full backup file/i), new File(["zip"], "b.zip"));
    await screen.findByText("New notes: 38");
    await user.click(screen.getByRole("button", { name: /^restore$/i }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Restore into 「Only me」? New notes: 38、Tasks: 6."), expect.anything());
  });

  it("sends a new key with every ask, never the upload id", async () => {
    await backupRestore.apply("u-1", "s-personal", "merge");
    await backupRestore.apply("u-1", "s-personal", "merge");
    expect(new Set(sent.keys).size).toBe(2);
    expect(sent.keys).not.toContain("u-1");
  });
});
