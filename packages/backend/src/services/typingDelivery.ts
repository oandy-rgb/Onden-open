// A save that carries `typing`: the edits a page recorded while no live-editing room was taking them (docs/architecture/proposals/
// offline-typing-one-record-2026-12-28.md §2). The page only sends its save; which way it goes is decided here: the open room takes its own
// editor's edits, or the note saves what of the record it has not taken yet. What is taken and what is refused is spine/typingMarks.ts.
//
//   await saveWithTyping(workspaceId, noteId, { title }, rawBody.typing, rawBody.markdown, { actor })
//   // → the save's answer, with `typingTaken: { writer, n }`: that writer's first n edits are in the note (or listed as a conflict beside it)
//
// Refusals write nothing: 409 `typing_unusable` (the page keeps the record for the person), 409 `typing_out_of_order` with `waiting` (the
// records of those writers are delivered first).
import { z } from "zod";
import { isCalendarDay } from "@onden/markdown";
import { Replica, REPLICA_LIMITS } from "@onden/markdown/replay";
import { bodyEditOpsAreWellFormed, type BodyEditOp } from "../spine/bodyEditOps.js";
import { tiedTextHashes } from "../spine/historyLayer.js";
import {
  anothersTyping, judgeTyping, lastOfWriter, readTypingMarks, storedTextHash, typingWritesAreNews, withTypingGate,
  type TypingDelivery, type TypingRoom,
} from "../spine/typingMarks.js";
import { CodedStatusError } from "../statusError.js";
import { NODE_MARKDOWN_MAX, sha256Hex } from "../utils.js";
import { updateNode, type NodeChanges, type NodeSaveResult } from "./nodeUpdate.js";
import type { ActorCtx } from "../types.js";

// an editor's name, or the name a room gave an outside save (spine/typingMarks.ts): no ":", which separates it from the edit's number
const writer = z.string().min(1).max(80).regex(/^[^:]+$/);
const editId = z.string().max(80).regex(/^[^:]+:[1-9][0-9]{0,15}$/);
const parent = z.string().max(80);
const deliverySchema = z.object({
  writer,
  record: z.object({
    base: z.string().max(NODE_MARKDOWN_MAX),
    heads: z.array(parent).max(64),
    edits: z.array(z.object({
      id: editId,
      parents: z.array(parent).max(64),
      ops: z.custom<BodyEditOp[]>((ops) => bodyEditOpsAreWellFormed(ops) && ops.length > 0),
    })).max(REPLICA_LIMITS.maxWindow),
    born: z.record(writer, z.string().refine((day) => isCalendarDay(day))),
  }),
  after: z.array(writer).max(64),
  room: z.object({ epoch: z.string().max(32), version: z.number().int().min(0) }).optional(),
});

const malformed = () => new CodedStatusError(400, "typing_malformed", "typing_malformed");

/** `typing` as a request sent it: 400 `typing_malformed` when it is not a delivery, or numbers one writer's edits with a repeat or a gap. */
function readDelivery(raw: unknown): TypingDelivery {
  const parsed = deliverySchema.safeParse(raw);
  if (!parsed.success) throw malformed();
  const last = new Map<string, number>();
  for (const { id } of parsed.data.record.edits) {
    const [name, n] = id.split(":") as [string, string];
    if (last.has(name) && Number(n) !== last.get(name)! + 1) throw malformed();
    last.set(name, Number(n));
  }
  return parsed.data;
}

/** 409 `typing_unusable`: nothing was written; the page keeps the record for the person. */
const unusable = () => new CodedStatusError(409, "typing_unusable", "typing_unusable");
/** 409 `typing_out_of_order`: nothing was written; the records of `waiting` are delivered first. */
export class TypingOutOfOrderError extends CodedStatusError {
  constructor(readonly waiting: string[]) { super(409, "typing_out_of_order", "typing_out_of_order"); }
}

/** Whether the room that is open for the note took the record's own edits, and the note holds them now. */
async function takenByRoom(room: TypingRoom, delivery: TypingDelivery, screen: string, workspaceId: string, noteId: string): Promise<boolean> {
  // only the very making of the room the record came out of can be handed its edits, and only when the record is all of the screen. A record
  // that took over from other writers is judged in full (judgeTyping): they are delivered first, and are marked followed with it.
  if (delivery.room?.epoch !== room.epoch || delivery.after.length > 0) return false;
  const drawn = Replica.render(delivery.record, () => true, () => false);
  if (!drawn.ok || drawn.screen !== screen) return false;
  const own = delivery.record.edits.filter((e) => e.id.startsWith(`${delivery.writer}:`));
  if (own.length === 0) return false;
  const answer = await room.deliver(delivery.writer, delivery.room.version, own);
  if (answer === "rewritten") throw unusable();
  // (edits that net to nothing make no version, so nothing marks them: the save below then does)
  return answer === "stored" && (await takenOf(workspaceId, noteId, delivery)) !== null;
}

/** What the answer of a delivery says was taken: null while the note's marks do not cover the writer's last edit, and for a writer that ended
 *  (the whole screen was saved instead), whose page starts anew. */
async function takenOf(workspaceId: string, noteId: string, { writer: name, record }: TypingDelivery): Promise<{ writer: string; n: number } | null> {
  const n = lastOfWriter(record.edits, name);
  const read = (await readTypingMarks(workspaceId, noteId)).mark(name, record.born[name] ?? "");
  return read !== null && read !== "unknown" && read.end !== "stopped" && read.n >= n ? { writer: name, n } : null;
}

export async function saveWithTyping(
  workspaceId: string,
  noteId: string,
  input: NodeChanges,
  raw: unknown,
  screen: string,
  options: { actor: ActorCtx } & Parameters<typeof updateNode>[3],
): Promise<NodeSaveResult & { typingTaken: { writer: string; n: number } | null }> {
  const delivery = readDelivery(raw);
  const { markdown: _screen, ...rest } = input;
  return withTypingGate(workspaceId, noteId, delivery.writer, options.actor.id, async (room) => {
    if (room) {
      await room.seal(delivery.after);
      await room.flush();
      // the room takes its editors' edits without judging the record
      if (anothersTyping(delivery, options.actor.id, (await readTypingMarks(workspaceId, noteId)).mark)) throw unusable();
      if (await takenByRoom(room, delivery, screen, workspaceId, noteId)) {
        const saved = await updateNode(workspaceId, noteId, rest, { ...options, baseMarkdown: undefined, bodyChange: undefined });
        return { ...saved, typingTaken: await takenOf(workspaceId, noteId, delivery) };
      }
    }
    const saved = await updateNode(workspaceId, noteId, rest, {
      ...options, baseMarkdown: undefined, bodyChange: undefined,
      delivery: async () => {
        const marks = await readTypingMarks(workspaceId, noteId);
        const writers = delivery.record.edits.map((e) => e.id.slice(0, e.id.indexOf(":")));
        const hashes = [sha256Hex(delivery.record.base), ...writers.flatMap((w) => storedTextHash(w) ?? [])];
        const tied = await tiedTextHashes(noteId, hashes);
        const verdict = judgeTyping(delivery, screen, options.actor.id, marks.mark, (hash) => tied.has(hash));
        if (verdict.kind === "unusable") throw unusable();
        if (verdict.kind === "out_of_order") throw new TypingOutOfOrderError(verdict.waiting);
        return { markdown: verdict.text, baseMarkdown: verdict.base, typing: verdict.writes, marksAreNews: typingWritesAreNews(verdict.writes, marks.mark) };
      },
    });
    // the room is told of the save by itself; this writer's later batches must not put the same words in again
    if (room) await room.seal([delivery.writer]);
    return { ...saved, typingTaken: await takenOf(workspaceId, noteId, delivery) };
  });
}

/** A save with `typing` sends its whole text beside it, and no other way of saying the body. */
export function assertTypingSave(body: Record<string, unknown>): asserts body is Record<string, unknown> & { markdown: string } {
  if (typeof body.markdown !== "string" || body.markdown_patch !== undefined) throw malformed();
}
