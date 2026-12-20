import { Hono } from "hono";
import { requireActor } from "../../spine/mutate.js";
import { getWorkspaceId } from "../../services/workspaceId.js";
import type { ActorCtx } from "../../types.js";
import { mapPlaces } from "./places.js";
import { serveBasemap } from "./basemap.js";

// /api/map — the map page's two reads.
//   GET /api/map/places         the reader's notes with a place, and how many have none (places.ts)
//   GET /api/map/basemap.pmtiles the base map file, in parts (Range), for signed-in people only (basemap.ts)
const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();

router.get("/places", async (c) => {
  const actor = requireActor(c.get("actor"));
  return c.json(await mapPlaces(actor, await getWorkspaceId()));
});

router.on(["GET", "HEAD"], "/basemap.pmtiles", (c) => {
  requireActor(c.get("actor"));
  return serveBasemap(c.req.raw);
});

export default router;
