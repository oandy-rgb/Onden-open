import { Hono } from "hono";
import type { ActorCtx } from "../types.js";
import { importedKeys, importedKeysQuery, importStickers, importStickersSchema, changeSticker, deleteSticker, listStickers, purgeSticker, putBackSticker, saveSticker, saveStickerSchema, stickerChangeSchema } from "../services/stickers.js";
import { z } from "zod";
import { parseBody, parseQuery, uuidParam } from "./params.js";

const listQuery = z.object({ deleted: z.literal("1").optional() });

// The signed-in person's stickers (services/stickers.ts, which owns every rule; this file only reads requests). Nobody else's are reachable:
// another person's id answers 404.
//
//   GET    /api/stickers                 → { stickers }   the person's stickers, newest first
//   GET    /api/stickers?deleted=1       → { stickers }   the ones in "recently deleted"
//   POST   /api/stickers                 { id, name, set_name, content } → { sticker }   「存成貼紙」 (a retry with the same id answers the same sticker)
//   GET    /api/stickers/import?library= → { live, deleted }                              the keys of that library's items already here
//   POST   /api/stickers/import          { id, set_name, library, file, licence, author, put_back, items } → { added, … }   one library as one set
//   PATCH  /api/stickers/:id             { name?, set_name?, favourite? } → { sticker }
//   POST   /api/stickers/:id/delete      → { sticker }    into "recently deleted"
//   POST   /api/stickers/:id/put-back    → { sticker }    back out of it
//   DELETE /api/stickers/:id             → { ok }         for good (only from "recently deleted")

const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();

router.get("/", async (c) => c.json({ stickers: await listStickers(c.get("actor"), { deleted: parseQuery(c, listQuery).deleted === "1" }) }));
router.post("/", async (c) => c.json({ sticker: await saveSticker(c.get("actor"), await parseBody(c, saveStickerSchema)) }));
router.get("/import", async (c) => c.json(await importedKeys(c.get("actor"), parseQuery(c, importedKeysQuery))));
router.post("/import", async (c) => c.json(await importStickers(c.get("actor"), await parseBody(c, importStickersSchema))));
router.patch("/:id", async (c) => c.json({ sticker: await changeSticker(c.get("actor"), uuidParam(c, "id"), await parseBody(c, stickerChangeSchema)) }));
router.post("/:id/delete", async (c) => c.json({ sticker: await deleteSticker(c.get("actor"), uuidParam(c, "id")) }));
router.post("/:id/put-back", async (c) => c.json({ sticker: await putBackSticker(c.get("actor"), uuidParam(c, "id")) }));
router.delete("/:id", async (c) => {
  await purgeSticker(c.get("actor"), uuidParam(c, "id"));
  return c.json({ ok: true });
});

export default router;
