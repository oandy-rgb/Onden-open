// Which devices a person has (Settings › My devices; GET /api/me/devices): the server, the browsers and apps of theirs that it is talking to now,
// and the devices that keep their own copy. One answer with one shape of row (@onden/markdown MyDeviceRow); the page only draws it.
//
//   holdDeviceConnection(actor, asking)   an open event stream (routes/events.ts); returns the release
//   myDevices(actor, userAgent)           the list; the asking device is the request's (X-Onden-Device-Id, requestContext.ts)
//
// WHAT "CONNECTED NOW" IS: an event stream held open, kept in this process's memory only. Nothing is stored, nothing is remembered after the stream
// closed, and a server restart starts from nothing (the pages reconnect by themselves). Rows are only ever the asking person's own.
// Several tabs of one browser are one row (they share its id, lib/deviceId.ts on the page). A connection that sent no id cannot be told from another
// of the same name, so those are one row per name.
// A JOINED device holds no stream to this server (its page talks to its own copy), so it is never also a connected row here; on the copy itself the
// server marks the row of the device that asks (`self`), and no second row is made for it.

import type { MyDeviceRow, MyDevices, PeerDevice } from "@onden/markdown/contract";
import { currentDeviceId } from "../requestContext.js";
import { isPerson, isWorkspaceOwner, requirePerson } from "../spine/authority.js";
import { StatusError } from "../statusError.js";
import type { ActorCtx } from "../types.js";
import { getWorkspaceId } from "./workspaceId.js";
import { isOnlyPerson, listMyDevices } from "./peerAdmission.js";
import { deviceKind, hubDevices, joinedHubUrl } from "./peerJoin.js";
import { peerTransportOn } from "./peerTransportSwitch.js";
import { userAgentSummary } from "./pushSubscriptions.js";

/** What an open stream says of the browser or app that holds it. */
type AskingDevice = { deviceId: string | null; userAgent: string | null };

type Connection = { deviceId: string | null; name: string | null; icon: MyDeviceRow["icon"] };

/** The open streams per person, oldest first. */
const open = new Map<string, Set<Connection>>();

/** A user agent is text from outside: only the known browser and system names of userAgentSummary come out of it, never the text itself. */
function connectionOf({ deviceId, userAgent }: AskingDevice): Connection {
  const name = userAgentSummary(userAgent) || null;
  const icon = /Android|iOS/.test(name ?? "") ? "phone" : /Windows|macOS|Linux/.test(name ?? "") ? "computer" : "browser";
  return { deviceId, name, icon };
}

/** Count `actor`'s open stream until the returned release is called. Only a person's own sign-in counts: a token and a temporary session are not. */
export function holdDeviceConnection(actor: ActorCtx, asking: AskingDevice): () => void {
  if (actor.type !== "human" || !isPerson(actor)) return () => {};
  const held = connectionOf(asking);
  const mine = open.get(actor.id) ?? new Set<Connection>();
  open.set(actor.id, mine.add(held));
  return () => {
    mine.delete(held);
    if (mine.size === 0 && open.get(actor.id) === mine) open.delete(actor.id);
  };
}

/** The asking device first (it is connected: it is asking, whether or not its stream is up yet), then the others that hold a stream. */
function connectedRows(actorId: string, asking: AskingDevice): MyDeviceRow[] {
  const sameDevice = (c: Connection) => c.deviceId ?? `name:${c.name}`;
  const current = connectionOf(asking);
  const devices = new Map([[sameDevice(current), current]]);
  for (const held of open.get(actorId) ?? []) if (!devices.has(sameDevice(held))) devices.set(sameDevice(held), held);
  return [...devices.values()].map(({ name, icon }, index) => ({ key: `connected-${index}`, role: "connected", name, icon, thisDevice: index === 0, joined: null }));
}

const serverRow = (address: string | null): MyDeviceRow => ({ key: "server", role: "server", name: address, icon: "server", thisDevice: false, joined: null });

const joinedRow = (device: PeerDevice): MyDeviceRow => ({
  key: `joined-${device.id}`, role: "joined", name: device.name,
  icon: device.kind === "desktop" ? "computer" : device.kind === "browser" ? "browser" : "server",
  thisDevice: device.self === true, joined: device,
});

/** The list as `actor` sees it. A person only (a token or a temporary session is refused); the joined devices are the workspace owner's.
 *    const { rows } = await myDevices(actor, c.req.header("user-agent") ?? null) */
export async function myDevices(actor: ActorCtx, userAgent: string | null): Promise<MyDevices> {
  requirePerson(actor, "my_devices");
  return deviceKind() ? listOnCopy(actor) : listOnServer(actor, { deviceId: currentDeviceId() ?? null, userAgent });
}

async function listOnServer(actor: ActorCtx, asking: AskingDevice): Promise<MyDevices> {
  const addable = peerTransportOn() && await isWorkspaceOwner(actor);
  const joined = addable ? await listMyDevices(actor) : [];
  const ownCopy = !peerTransportOn() ? undefined : !addable ? "owner_only" as const : await isOnlyPerson(await getWorkspaceId(), actor) ? "ready" as const : "members" as const;
  return { page: "server", rows: [serverRow(null), ...connectedRows(actor.id, asking), ...joined.map(joinedRow)], addable, problem: null, ownCopy };
}

/** On a device that keeps its own copy: its server and the server's devices. Before it joined (the browser's trial) there is no server, so no rows. */
async function listOnCopy(actor: ActorCtx): Promise<MyDevices> {
  const hubUrl = peerTransportOn() ? await joinedHubUrl() : null;
  if (!hubUrl) return { page: "copy", rows: [], addable: false, problem: null };
  const server = serverRow(hubUrl);
  // where the server's list cannot be had, this device is still here to be marked
  const here: MyDeviceRow = { key: "here", role: "connected", name: null, icon: deviceKind() === "desktop" ? "computer" : "browser", thisDevice: true, joined: null };
  if (!await isWorkspaceOwner(actor)) return { page: "copy", rows: [server, here], addable: false, problem: null };
  try {
    return { page: "copy", rows: [server, ...(await hubDevices(actor)).map(joinedRow)], addable: false, problem: null };
  } catch (error) {
    if (!(error instanceof StatusError)) throw error;
    return { page: "copy", rows: [server, here], addable: false, problem: (error as { code?: string }).code ?? "peer_unreachable" };
  }
}
