// What the environment this page runs in can do at all — not what the person may do (that is lib/capabilities.ts,
// the server's permissions). One question for every caller instead of each screen guessing from something else (a
// session, a URL, a build flag). Design: docs/architecture/proposals/local-node-account-mode-2026-12-07.md §2.
//
// Which kind of page this is (HostKind) is fixed for the life of the page: the shell that owns the page declares it
// (declareHost) before it mounts the app, so code that runs before any screen — the sync engine raising the gate at
// boot, the local copy deciding whether to open — reads the same answer as the screens do. Another kind of page is
// another page load.
//
//   const kind = hostKind();                 // "server" unless a shell said otherwise
//   if (hostCan("deviceSync")) …             // this page's writes count on this device; its backend exchanges with the owner's server
//   if (hostCan("keepsSavesHere")) …         // …and a write this device committed is a save the person may be told is kept

import { registerModuleState } from "./moduleState";

/** Which backend this page talks to. */
export type HostKind =
  /** A server somewhere else (the web, the Android app, the desktop app that has not joined a server): the page keeps a
   *  copy of the notes (sql.js) and a queue of writes not yet answered. */
  | "server"
  /** The browser version's own backend (src/browserApp), one person, no sign-in, nothing synced: the trial. */
  | "localTrial"
  /** The browser version's own backend, joined to the owner's server (backend browser/peerNode.ts): the people and
   *  members come from that server through the exchange, a write counts once this device's backend committed it, and
   *  the page keeps no copy of its own (lib/localDb.ts never starts its worker, so sql.js is not loaded). */
  | "localNode";

type HostCapability =
  /** Signing in, signing out, switching account. */
  | "accounts"
  /** The notes are also on a server, so screens may say what a server keeps. The page's kind gives the answer until the
   *  device's own backend says whether it joined one (declareServerLink). */
  | "serverCopy"
  /** The page can be pointed at another server (Settings › 帳號 › 伺服器位址), joined to one or not. */
  | "changeServer"
  /** Other people: members, invites, sharing a space. */
  | "members"
  /** The workspace waits for the read-membership check (lib/data/syncEngine.ts, AppState.membershipGated). The check
   *  compares the page's own copy with the server; a page without that copy has nothing to check. */
  | "membershipCheck"
  /** The backend runs in this browser: it answers with no network, so the browser's online/offline says nothing
   *  about whether a request or a write can be made. */
  | "backendHere"
  /** This device's backend exchanges with the owner's server: the save line says what has not reached it yet, and a
   *  write is answered by this device (no queue in the page). */
  | "deviceSync"
  /** Writing still works with no network. */
  | "worksOffline"
  /** A write this device's backend committed is a save confirmation, the third kind beside "the server accepted it" and
   *  "the offline queue holds it" (owner, 2026-12-13: docs/agents/errors-and-saves.md 「保存確認」). Only on a localNode page
   *  whose storage the browser promised to keep (navigator.storage.persist() answered true, declareStorageKept): without
   *  that promise the browser may clear the notes, so a commit here is not "kept" and no screen may say it is. */
  | "keepsSavesHere"
  /** Inviting, removing people and handing the workspace over are done on this page. A device's people are its server's: they are
   *  changed on the server's page, and the device shows them as they arrive (local-node-account-mode §6.2 point 6, §10 question 1). */
  | "managePeople"
  /** Putting notes on a public website: it needs a server that serves the pages to readers. The browser version's backend
   *  (trial or device) serves no readers, and its build replaces the publishing libraries with stand-ins (browser-app.md §7). */
  | "publishing"
  /** A link to a file of the server is followed by the browser itself, which then also tells when it started. Where the
   *  backend lives in this page (both browser-version kinds), the page makes the file and answers for the whole job
   *  (lib/browserAppBridge.ts). */
  | "browserDownloads"
  /** Editing one note with others at the same moment (modules/collab, an experiment the server switches on): a room needs a server
   *  that every editor reaches. The trial has nobody to edit with. A localNode page's backend forwards the room to the server
   *  (backend modules/collab/hubForward.ts), when it says live editing is on (bootstrap `features.realtime_collab`; the browser
   *  version's backend does not forward yet and never says so). */
  | "liveEditing";

// `keepsSavesHere` here is what the kind allows; hostCan also asks the storage promise (declareStorageKept).
const CAN: Record<HostKind, Record<HostCapability, boolean>> = {
  server: { backendHere: false, accounts: true, serverCopy: true, changeServer: true, members: true, membershipCheck: true, deviceSync: false, worksOffline: true, keepsSavesHere: false, managePeople: true, publishing: true, browserDownloads: true, liveEditing: true },
  // One person, one copy of the notes, no server to ask who else may read them.
  localTrial: { backendHere: true, accounts: false, serverCopy: false, changeServer: false, members: false, membershipCheck: false, deviceSync: false, worksOffline: true, keepsSavesHere: false, managePeople: false, publishing: false, browserDownloads: false, liveEditing: false },
  // The people are the server's (they arrive with the notes); there is no page copy for the membership check to compare.
  localNode: { backendHere: true, accounts: true, serverCopy: true, changeServer: true, members: true, membershipCheck: false, deviceSync: true, worksOffline: true, keepsSavesHere: true, managePeople: false, publishing: false, browserDownloads: false, liveEditing: true },
};

let declared: HostKind | null = null;
/** "localNode": the address of the owner's server this device joined (its backend's GET /api/peer/hub `hubUrl`). */
let hub: string | null = null;
/** The browser's answer to navigator.storage.persist() (lib/storagePersist.ts): true granted, false refused, null it
 *  could not say; undefined: nobody asked yet. Only `true` lets a commit here count as kept (null counts as not:
 *  docs/architecture/proposals/local-node-account-mode-2026-12-07.md §10 題 4). */
let storageKept: boolean | null | undefined;

/** The shell that owns this page (browserApp/BrowserAppShell.tsx), before it mounts the app. Declaring the same kind
 *  again changes nothing; a different one throws: a page does not change kind under the code that already read it. */
export function declareHost(kind: HostKind, hubUrl: string | null = null): void {
  if (declared !== null && declared !== kind) throw new Error(`this page was declared ${declared}; it cannot become ${kind}`);
  if (kind === "localNode" && !hubUrl) throw new Error("one of the owner's devices is declared with the address of their server");
  declared = kind;
  hub = kind === "localNode" ? hubUrl : null;
}

/** The owner's server this page's device joined; null on any other kind of page. The account of such a page is that server's
 *  (lib/accountStorage.ts keys the page's own storage by it), and the people are changed there. */
export function hostHubUrl(): string | null {
  return hostKind() === "localNode" ? hub : null;
}

/** A device's page (the desktop app, the browser version) talks to its own backend: whether the notes are on a server too,
 *  as that backend last answered (lib/data/peerPairing.ts). Until it answers, the page's kind says. */
let serverLinked: boolean | null = null;
const linkListeners = new Set<() => void>();
export function declareServerLink(linked: boolean): void {
  if (serverLinked === linked) return;
  serverLinked = linked;
  for (const listener of linkListeners) listener();
}
/** Told when the answer changes, for a screen already open (useSyncExternalStore). */
export function subscribeServerLink(listener: () => void): () => void {
  linkListeners.add(listener);
  return () => { linkListeners.delete(listener); };
}

/** The shell, with the browser's answer to navigator.storage.persist(), before it mounts the app (BrowserAppShell.tsx). Fixed for
 *  the page like its kind: a later answer changes nothing (a promise given after the app read "not kept" is the next page's). */
export function declareStorageKept(answer: boolean | null): void {
  if (storageKept === undefined) storageKept = answer;
}

/** This page's kind: "server" unless its shell declared another. */
export function hostKind(): HostKind {
  return declared ?? "server";
}

/** Whether this environment has `capability`. */
export function hostCan(capability: HostCapability): boolean {
  if (capability === "keepsSavesHere") return CAN[hostKind()].keepsSavesHere && storageKept === true;
  if (capability === "serverCopy" && serverLinked !== null) return serverLinked;
  return CAN[hostKind()][capability];
}

// Production never forgets the declaration (another kind is another page load); a test starts from a page with a server.
registerModuleState({ name: "hostCapabilities", scope: "page", clear: () => { declared = null; hub = null; storageKept = undefined; serverLinked = null; } });
