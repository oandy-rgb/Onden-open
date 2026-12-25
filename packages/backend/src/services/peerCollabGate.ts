// What a device's credential must pass to take part in a live-editing room (/api/peer/collab, modules/collab/peerRoutes.ts): the conditions of an exchange
// (services/peerExchange.ts) and the device's turn code. The room is told of the device's owner; this file is what stands between the credential and that.
import type { PeerCtx } from "../types.js";
import { sha256Hex } from "../utils.js";
import { CodedStatusError } from "../statusError.js";
import { assertMediaMayTravel, peerCentre } from "./peerExchange.js";
import { isTurnCode, judgeTurn } from "./peerTurn.js";

type Device = Pick<PeerCtx, "workspaceId" | "peerNode">;

/** The device stands (switch, not removed, no copy seen, server not restored), has joined, holds the whole workspace, and the owner is the only person;
 *  `full` also asks that nothing is outside the owner's read and every table is carried (it reads every table: asked when text is first handed over, not at
 *  each batch of typing). The same conditions, and refusal codes, as the attachments of an exchange. */
export async function assertDeviceMayCoedit(peer: Device, opts: { full: boolean }): Promise<void> {
  await assertMediaMayTravel(peer, peerCentre, opts);
}

/** Joining rotates the device's turn code as a step of an exchange does (services/peerTurn.ts), so a copy of the credential that joins is noticed at the
 *  device's next exchange. The device keeps the offered code before it sends this, and serialises it with its exchanges. */
export async function takeJoinTurn(peer: Device, turn: string | null, next: string): Promise<void> {
  if (!isTurnCode(next) || (turn !== null && !isTurnCode(turn))) throw malformed();
  const ok = await peerCentre.records.change(peer, (rec) => {
    const verdict = judgeTurn(rec, turn, next);
    return { next: { ...rec, ...verdict.next }, result: verdict.ok };
  });
  if (!ok) throw new CodedStatusError(409, "peer_clone_suspected", "the device brought a turn code that is not its current one");
}

/** Every other request of a room brings the current code and leaves it: a copy holding an old one opens nothing. A stale one is only refused, not held
 *  against the device: its own exchange may have moved the code while the request was on its way, and it sends it again with the new one. */
export async function assertCurrentTurn(peer: Device, turn: string | null): Promise<void> {
  if (turn !== null && !isTurnCode(turn)) throw malformed();
  const rec = await peerCentre.records.read(peer);
  if (!rec || rec.turn !== (turn === null ? null : sha256Hex(turn))) throw new CodedStatusError(409, "peer_turn_stale", "not the device's current turn code");
}

const malformed = () => new CodedStatusError(422, "peer_turn_malformed", "a turn code is 43 characters of base64url");
