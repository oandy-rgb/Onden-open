import type { NoteMemories } from "@onden/contract";
import { Hono } from "hono";
import { getWorkspaceId } from "../services/workspaceId.js";
import { requireActor } from "../spine/mutate.js";
import { listMemories, MEMORY_CHARS, MEMORY_MAX } from "../services/noteMemories.js";
import type { ActorCtx } from "../types.js";

const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();

// What the notes mark `{{memory}}`, for the AI page's 「記憶」 tab (services/noteMemories.ts decides what is read and what
// an AI is told).
router.get("/", async (c) => {
  const memories = await listMemories(requireActor(c.get("actor")), await getWorkspaceId());
  return c.json({ memories, limits: { items: MEMORY_MAX, chars: MEMORY_CHARS } } satisfies NoteMemories);
});

export default router;
