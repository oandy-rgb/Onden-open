// An ```explainer block is text of the note: the Markdown export (one note) writes it character for character, and
// importing that file gives the same note body (plus the file's final newline). Nothing on the way runs it (the backend has no interpreter).
import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { q, getWorkspaceId } from "../db.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
import { importMarkdownNote } from "../modules/importers/markdown/note.js";
import { createNote } from "../services/noteCreate.js";
import { exportedSingleNoteFile } from "../services/exportZip.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();
const fixture: ActorCtx = { id: "explainer-export", name: "Explainer export", type: "human", role: "admin" };

// Everything another part of Markdown would rewrite, inside the program.
const PROGRAM = [
  "const a = [[1, 2], [3]]; // [[not a link]] ((not a ref)) #not-a-tag ^notablock",
  "\tsay(\"- [ ] not a task %% not a comment %%\");   ",
  "",
  "  say(`![](https://example.com/x.png) ```  <script>alert(1)</script> 講解 🧪`);",
].join("\n");
const BODY = ["前言。", "", "````explainer", PROGRAM, "````", "", "- 清單裡的：", "  ```explainer", "  say(1)", "  ```", "", "> ```explainer", "> say(2)", "> ```", "", "```explainer", "say(3)", "```"].join("\n");

describe.skipIf(!isTestDatabase())("an explainer block through the Markdown export and import", () => {
  it("comes back character for character", async () => {
    ownWorkspace = (await q<{ id: string }>("INSERT INTO workspaces (name, slug) VALUES ('Test', $1) RETURNING id::text", [`explainer-${randomUUID()}`])).rows[0]!.id;
    const workspaceId = await getWorkspaceId();
    const actor = await persistActor(workspaceId, fixture);
    const title = `explainer ${randomUUID().slice(0, 8)}`;
    const created = await createNote({ actor, workspaceId, title, markdown: BODY, parentId: null, event: { uiContext: "test.explainer" } });
    const id = String(created.node.id);
    const bodyOf = async (node: string) => (await q<{ markdown: string }>("SELECT markdown FROM content_nodes WHERE id = $1", [node])).rows[0]!.markdown;
    const saved = await bodyOf(id);
    expect(saved).toBe(BODY);

    const file = await exportedSingleNoteFile(actor, workspaceId, id, { title, markdown: saved }, "text");
    expect(file).toContain(BODY);

    const imported = await importMarkdownNote({ actor, workspaceId, source: { id: randomUUID(), name: "explainer" }, file: { path: `${title}.md`, content: file! }, parentId: null, reuse: false });
    expect(imported.status).toBe("imported");
    const rows = await q<{ id: string }>("SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND title = $2 AND id <> $3", [workspaceId, title, id]);
    // The file ends with a newline, as every exported note does, and the imported body keeps it: nothing else differs.
    expect(await bodyOf(rows.rows[0]!.id)).toBe(`${BODY}\n`);
  });
});
