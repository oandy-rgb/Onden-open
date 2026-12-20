// POST /api/places/resolve — the place a pasted Google Maps link names (services/placeLink.ts), for the place line
// under a note's title. It reads; nothing is written (the place is stored by PUT /api/nodes/:id/attributes/_place).
// A POST so the link stays out of access logs. The answer is the parse result, not an error: a link that names no
// place is an ordinary outcome the app words in one sentence.

import { Hono } from "hono";
import { z } from "zod";
import { PLACE_URL_MAX } from "@onden/markdown/place";
import { requireActor } from "../spine/mutate.js";
import { assertMayReachOut } from "../spine/authority.js";
import { resolvePlaceLink } from "../services/placeLink.js";
import { parseBody } from "./params.js";
import type { ActorCtx } from "../types.js";

const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();

router.post("/resolve", async (c) => {
  const actor = requireActor(c.get("actor"));
  assertMayReachOut(actor);
  const { text } = await parseBody(c, z.object({ text: z.string().min(1).max(PLACE_URL_MAX + 400) }));
  return c.json(await resolvePlaceLink(text));
});

export default router;
