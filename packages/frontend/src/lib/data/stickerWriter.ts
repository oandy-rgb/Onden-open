// A person's stickers (backend services/stickers.ts, proposal docs/architecture/proposals/stickers-2026-12-06.md §5.5): save one, rename, move to
// another set, mark as a favourite, move into "recently deleted" and back, delete for good; and the list. Each person has their own.
//
// Saves go through the write lifecycle like every write: the client mints the id, so a resend after a lost answer finds the sticker it made; offline the
// save waits in the write queue (`{ status: "queued" }`) and the dialog says so ("will save when online"), never "saved". A refused write is reported once
// by the lifecycle (writeErrors) and thrown, so a dialog that waits for it keeps what the person typed.

import { api } from "../api";
import { randomUUID } from "../uuid";
import { makeWriteLifecycle } from "./writeLifecycle";
import type { WriteResult } from "./writeQueue";
import type { DataCtx } from "./types";
import type { Sticker, StickerImportResult } from "@onden/contract";

/** What 「存成貼紙」 sends: the piece of the page in page units from its top-left corner; a picture is the page's `src`, the server turns it into its hash. */
export type StickerDraft = {
  name: string; setName: string;
  content: { box: { w: number; h: number }; ink: { strokes: unknown[]; shapes: unknown[] }; texts: unknown[]; images: Array<{ x: number; y: number; w: number; h: number; src: string; alt: string }> };
};

/** A library file's chosen stickers, as the importer converted them. `licence`: what the person said about it. */
export type StickerImportDraft = {
  setName: string; library: string; file: string; licence: "mit" | "own" | "unknown"; author: string; putBack: boolean;
  items: Array<{ key: string; name: string; created?: number; content: unknown }>;
};

export function makeStickerWriter(ctx: DataCtx) {
  const commit = makeWriteLifecycle(ctx);
  const patch = (id: string, body: Record<string, unknown>) => commit<{ sticker: Sticker }>(`sticker:${id}`, { method: "PATCH", path: `/api/stickers/${id}`, body: JSON.stringify(body) });
  return {
    /** The person's stickers, newest first; `deleted`: the ones in "recently deleted". Needs the server (the list is not kept on the device yet). */
    list: async (deleted = false): Promise<Sticker[]> => (await api<{ stickers: Sticker[] }>(`/api/stickers${deleted ? "?deleted=1" : ""}`)).stickers,
    save(draft: StickerDraft): Promise<WriteResult<{ sticker: Sticker }>> {
      const id = randomUUID();
      return commit<{ sticker: Sticker }>(`sticker:${id}`, {
        method: "POST", path: "/api/stickers", idemKey: id,
        body: JSON.stringify({ id, name: draft.name.trim(), set_name: draft.setName.trim(), content: draft.content }),
      });
    },
    /** One write: all the chosen stickers or none. */
    importSet(draft: StickerImportDraft): Promise<WriteResult<StickerImportResult>> {
      const id = randomUUID();
      return commit<StickerImportResult>(`sticker:${id}`, {
        method: "POST", path: "/api/stickers/import", idemKey: id,
        body: JSON.stringify({
          id, set_name: draft.setName.trim(), library: draft.library, file: draft.file, licence: draft.licence, author: draft.author.trim(), put_back: draft.putBack, items: draft.items,
        }),
      });
    },
    /** Put an import away again (History's undo of its one event): its stickers go to recently deleted. */
    undoImport: (eventId: string) => commit<unknown>(`sticker:${eventId}`, { method: "POST", path: `/api/events/${eventId}/restore`, body: "{}" }),
    rename: (id: string, name: string) => patch(id, { name: name.trim() }),
    moveToSet: (id: string, setName: string) => patch(id, { set_name: setName.trim() }),
    setFavourite: (id: string, favourite: boolean) => patch(id, { favourite }),
    remove: (id: string) => commit<{ sticker: Sticker }>(`sticker:${id}`, { method: "POST", path: `/api/stickers/${id}/delete`, body: null }),
    putBack: (id: string) => commit<{ sticker: Sticker }>(`sticker:${id}`, { method: "POST", path: `/api/stickers/${id}/put-back`, body: null }),
    purge: (id: string) => commit<{ ok: true }>(`sticker:${id}`, { method: "DELETE", path: `/api/stickers/${id}`, body: null }, { destructive: true }),
  };
}
