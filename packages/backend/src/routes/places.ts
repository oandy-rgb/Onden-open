// POST /api/nodes/:id/place-link — the place a pasted Google Maps link names (services/placeLink.ts), for the place
// line under that note's title. It reads; nothing is written (the place is stored by PUT
// /api/nodes/:id/attributes/_place). Scoped to the note it is for: the caller must be able to set that note's
// attributes, so the server fetches a share link only for someone who could store its place, and a note of another
// workspace (or one the caller cannot edit) answers as the attribute write would, before anything is parsed or fetched.
// A POST so the link stays out of access logs. The answer is the parse result, not an error: a link that names no
// place is an ordinary outcome the app words in one sentence.

import { Hono } from "hono";
import { z } from "zod";
import { PLACE_URL_MAX } from "@onden/markdown/place";
import { requireActor } from "../spine/mutate.js";
import { assertAuthority, assertMayReachOut } from "../spine/authority.js";
import { resolvePlaceLink } from "../services/placeLink.js";
import { parseBody, uuidParam } from "./params.js";
import type { ActorCtx } from "../types.js";

const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();

router.post("/:id/place-link", async (c) => {
  const actor = requireActor(c.get("actor"));
  const id = uuidParam(c, "id");
  // Unreadable answers as missing (no existence probe); readable but not editable is refused like the attribute write.
  await assertAuthority(actor, { kind: "node", nodeId: id, op: "read" });
  await assertAuthority(actor, { kind: "node", nodeId: id, op: "set_attribute" });
  assertMayReachOut(actor);
  const { text } = await parseBody(c, z.object({ text: z.string().min(1).max(PLACE_URL_MAX + 400) }));
  return c.json(await resolvePlaceLink(text));
});

export default router;
