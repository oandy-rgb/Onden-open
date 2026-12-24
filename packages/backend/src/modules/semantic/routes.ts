import type { ModuleApp } from "../types.js";
import { getWorkspaceId } from "../../db.js";
import { requireActor } from "../../spine/mutate.js";
import { assertAuthority, requireOwnerPerson } from "../../spine/authority.js";
import { refreshSuggestedLinks, semanticSearchNodes } from "../../services/embeddings.js";
import { getEmbedder } from "../../services/embedder.js";
import { z } from "zod";
import { graphemeCount } from "@onden/markdown";
import { SEMANTIC_QUERY_MIN_GRAPHEMES } from "@onden/markdown/contract";
import { parseBody, parseQuery } from "../../routes/params.js";
import { workspaceHasModule } from "../../services/workspaceModules.js";
import { SEMANTIC_MODULE, indexProgress, resumeIndexing } from "./indexing.js";
import { CodedStatusError } from "../../statusError.js";

const MEANING_LIMIT = 5;

export function registerSemanticRoutes(app: ModuleApp): void {
  // Recompute + persist this node's semantic link suggestions (status='suggested'
  // edges the canvas renders). Human-triggered (e.g. a "find related" action).
  // Confirming a suggestion is the existing POST /api/edges with status='active'.
  app.post("/api/nodes/:id/suggested-links", async (c) => {
    const workspaceId = await getWorkspaceId();
    const id = c.req.param("id");
    const actor = requireActor(c.get("actor"));
    // Writing suggestions is a write on the source node.
    await assertAuthority(actor, { kind: "node", nodeId: id, op: "write_node" });
    const suggestions = await refreshSuggestedLinks(workspaceId, id, { actor });
    return c.json({ suggestions });
  });

  // How many of the reader's notes are ready, for the module's settings.
  app.get("/api/semantic/status", async (c) => {
    const workspaceId = await getWorkspaceId();
    return c.json(await indexProgress(workspaceId, requireActor(c.get("actor"))));
  });

  // The owner's one click: fetch the current model to this server (services/embedder.ts pins what and from where).
  // It runs on after the answer; its progress is read from the status. The request names the workspace the button
  // was pressed in; one that is not the workspace being served is refused.
  app.post("/api/semantic/model", async (c) => {
    const workspaceId = await getWorkspaceId();
    const actor = requireActor(c.get("actor"));
    await requireOwnerPerson(actor, "semantic_model", "only the owner of the workspace can download the model");
    const { workspace_id } = await parseBody(c, z.object({ workspace_id: z.uuid() }));
    if (workspace_id !== workspaceId) throw new CodedStatusError(404, "not_found", "that is not the workspace being served");
    await getEmbedder().download?.start(resumeIndexing);
    return c.json(await indexProgress(workspaceId, actor), 202);
  });

  // Notes whose meaning is near the query, among those the reader may read (semanticSearchNodes
  // pushes the read policy into its query). The one search (lib/data/noteSearch) asks here after
  // its exact matches; a hit too far away is not worth showing.
  app.get("/api/semantic/search", async (c) => {
    const workspaceId = await getWorkspaceId();
    const actor = requireActor(c.get("actor"));
    const text = parseQuery(c, z.object({ q: z.string().default("") })).q.trim();
    // Off: no meaning matches (reads of a module's own data stay open, but there is nothing to offer).
    if (graphemeCount(text) < SEMANTIC_QUERY_MIN_GRAPHEMES || !(await workspaceHasModule(workspaceId, SEMANTIC_MODULE))) return c.json([]);
    return c.json(await semanticSearchNodes(workspaceId, text, { actor, limit: MEANING_LIMIT, nearOnly: true }));
  });
}
