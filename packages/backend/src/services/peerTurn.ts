// The turn code against copies of a device (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.7): the device makes the codes (freshTurn), the centre
// takes only their form (isTurnCode) and judges each request's pair (judgeTurn). Both halves of the exchange use it (services/peerExchange.ts); pure, no database.
import { randomBytes } from "node:crypto";
import { sha256Hex } from "../utils.js";

/** What the centre keeps of a device's turn: the SHA-256 of its current code (null before its first exchange), and whether a copy was seen. */
type TurnState = { turn: string | null; cloneSuspected: boolean };
type TurnVerdict = { ok: boolean; next: TurnState };

/**
 * What the centre does with the turn codes of one request. Pure. Every request (have, pull, push) brings the device's current code and the next one, which the device
 * made and kept before sending. The request is taken when it brings the current code (the next one becomes current), or when the next one it offers is current already
 * (the same request, or another one offering the same code, was taken and its answer lost: the device offers the same code until an answer arrives). Anything else is a
 * second copy of the device, or a copy rolled back: suspected, and every step is refused from then on.
 *   judgeTurn({ turn: null, cloneSuspected: false }, null, "c1")            // { ok: true,  next: { turn: sha256("c1"), … } }
 *   judgeTurn({ turn: sha256("c1"), cloneSuspected: false }, null, "c1")    // { ok: true,  next: unchanged }   the answer was lost
 *   judgeTurn({ turn: sha256("c2"), cloneSuspected: false }, "c1", "c3")    // { ok: false, next: { cloneSuspected: true, … } }
 * Why two copies cannot both get writes in: a code is made by one copy after they split and reaches the centre in that copy's requests only, so once one copy's request
 * is taken the other's current code is no longer current, and its next request is refused (or, when the other asked in between, the first one's is). The one window: a
 * copy made in the instant between the device keeping an offer and sending it holds the same offer, and one request of each is taken; the device reads the bundle it
 * pushes BEFORE it keeps the offer (exchangeOnce), so that push carries only writes both copies hold, and the next request of either copy is refused.
 */
export function judgeTurn(state: TurnState, brought: string | null, next: string): TurnVerdict {
  if (state.cloneSuspected) return { ok: false, next: state };
  const isCurrent = brought === null ? state.turn === null : state.turn === sha256Hex(brought);
  if (isCurrent) return { ok: true, next: { ...state, turn: sha256Hex(next) } };
  if (state.turn !== null && state.turn === sha256Hex(next)) return { ok: true, next: state };
  return { ok: false, next: { ...state, cloneSuspected: true } };
}

/** A turn code: 32 random bytes, base64url (43 characters). The centre takes only that form (sync-trust-line.md, first layer: a value the asker chose). */
export const freshTurn = (): string => randomBytes(32).toString("base64url");
export const isTurnCode = (code: unknown): code is string => typeof code === "string" && /^[A-Za-z0-9_-]{43}$/.test(code);
