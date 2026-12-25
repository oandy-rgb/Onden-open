// A note's attributes follow its text where a person decides what the text is. Two devices change the note and the person keeps one version: every attribute a
// text computed must then say what the kept text says, also one only the other version had changed, and one the kept text no longer names. Only an attribute
// whose every version was computed from a text (spine/noteConflicts.ts textAttributes); one a person set by hand is never touched here.
//
// attributesFollowText({ workspaceId, noteId, actor })   inside a person's write. Reads the text the note shows and writes each such attribute as that text gives
//   it, or removes it when the text no longer names it; its other versions end. A choice also writes back one the text names and the note does not hold, unless
//   a person removed it (or nothing says who did). One whose versions all hold what the text gives already is left as it is
//   (equal values are no conflict, and writing them again would make this device's write compete with another's later change). Returns how many it wrote.
//     `choosing`: the person is keeping the version shown (services/noteConflicts.ts): every attribute a text computed.
//     without it, after a save: only those that hold another version, and nothing while the note's text does. An ordinary save keeps an attribute whose line
//     was taken out (services/nodes.ts: derivation adds and changes, never removes).
//   Nothing for anyone but a person (only a person chooses), and nothing when there is no text to read.
import { normalizeText } from "@onden/markdown";
import { isPerson } from "../spine/authority.js";
import { runCascade } from "../spine/mutate.js";
import { endAttributeHeads, textAttributes, versionsBeside } from "../spine/noteConflicts.js";
import type { ActorCtx } from "../types.js";
import { recordAttributeChange } from "./attributeChange.js";
import { bodyAttributes } from "./nodes.js";
import { shownTextOf } from "./shownBody.js";

export async function attributesFollowText({ workspaceId, noteId, actor, causeEventId, choosing = false }: {
  workspaceId: string; noteId: string; actor: ActorCtx; causeEventId?: string; choosing?: boolean;
}): Promise<number> {
  if (!isPerson(actor)) return 0;
  if (!choosing && (await versionsBeside(workspaceId, noteId)).size > 0) return 0;
  const text = await shownTextOf(workspaceId, noteId);
  if (text === null) return 0;
  const given = new Map([...bodyAttributes(text)].map(([key, next]) => [normalizeText(key), next]));
  const attributes = await textAttributes(workspaceId, noteId, { contestedOnly: !choosing, ...(choosing ? { named: [...given.keys()] } : {}) });
  const behind = attributes.map(({ key, held }) => ({ key, held, next: given.get(normalizeText(key)) ?? null }))
    .filter(({ held, next }) => held.some((value) => value !== (next?.value ?? null)));
  if (behind.length === 0) return 0;
  await runCascade({ actor, workspaceId, authority: { kind: "node", nodeId: noteId, op: "write_node" }, causeEventId }, async () => {
    for (const { key, next } of behind) {
      await recordAttributeChange({ workspaceId, nodeId: noteId, key, actor, next, rule: "always", authority: { kind: "cascade" }, uiContext: "sync.conflict.follow_text", removedBy: "markdown" });
      if (next) await endAttributeHeads(workspaceId, noteId, key, next);
    }
  });
  return behind.length;
}
