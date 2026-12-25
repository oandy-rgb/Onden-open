import { useEffect, useRef, useState } from "react";
import { getSelectedId, setSelectedId, useSelectedId, useBootstrapped, useMembershipGated, useAllNodes, useHomeNodeId } from "../lib/appStore";
import { dailyNotesEnabled, findDayNode } from "../lib/dayNode";
import { getLaunchPreference } from "../lib/launchPreference";
import { currentEntryId, landingHistory, navigate, parseLocation, type AppLocation } from "./useUrlLocation";
import { PREFS, getPref } from "../lib/prefs";
import { consumeFirstRunLanding, useFirstRunLanding } from "../lib/firstRunLanding";
import type { useUiMode } from "./useUiMode";
import type { ContentNode } from "../lib/api";
import { nodeOf } from "../lib/nodeIndex";
import { isTag } from "@onden/markdown/contract";
import { reads } from "../lib/data";

/** The longest the boot cover waits for today's note. Starting it can wait on the spaces list, the journal
 *  setting and a create request with no timeout of its own; on a half-working network that is tens of
 *  seconds of a screen nothing can be done on. Past this the workspace shows, and today's note still opens
 *  when it arrives unless the person has opened something else meanwhile (`stillWanted`). */
const LANDING_COVER_MAX_MS = 1000;

/** A note that exists and is not hidden (the landing targets must be openable). */
function isVisibleNote(nodes: ContentNode[], id: string): boolean {
  const node = nodeOf({ nodes }, id);
  return !!node && !node.hidden;
}

/** Where the launch ends when its setting has nothing to open (nothing to resume, no home note, today's
 *  note could not be started, daily notes off): the note left open last time, else the note changed most recently. With
 *  notes in the workspace the launch never ends on an empty editor. */
function fallbackLandingNote(data: { nodes: ContentNode[] }, lastNodeId: string | null): string | null {
  const openable = (node: ContentNode | undefined): node is ContentNode => !!node && !node.hidden && !isTag(node);
  const last = nodeOf(data, lastNodeId);
  if (openable(last)) return last.id;
  let newest: ContentNode | null = null;
  for (const node of data.nodes) {
    if (openable(node) && (!newest || (node.updated_at ?? "") > (newest.updated_at ?? ""))) newest = node;
  }
  return newest?.id ?? null;
}

type Options = {
  /** The URL's location at boot (useUrlLocation.readLocation). */
  initialLocation: AppLocation;
  ui: Pick<ReturnType<typeof useUiMode>, "setMode" | "setNotesView" | "setOverviewMobileTab">;
  openNote: (id: string) => void;
  /** Opens (or creates) today's note; resolves to its id (null: not opened). */
  openDailyNote: (options?: { announce?: boolean; stillWanted?: () => boolean }) => Promise<string | null>;
};

/**
 * Where the workspace lands once it has loaded: a deep link wins, otherwise
 * the user's launch setting (resume-last by default / today / home).
 *
 * Returns `landed`: false while the launch is still going to move the screen (the pick waits for the data,
 * the membership check and maybe today's note from the server). The caller keeps the workspace off screen
 * until then, so nothing is drawn that the landing then covers: a phone used to draw the notes list and its
 * top bar first and replace them with the note a moment later, under a finger already on its way.
 * Waiting for today's note is capped at LANDING_COVER_MAX_MS: on a slow network the screen may then change
 * once more when the note arrives, which beats a cover nothing can be done behind.
 *
 * Call it in the first render: it captures the PREVIOUS session's last
 * location before useUrlSync's effects overwrite the stored one.
 */
export function useLandingNote({ initialLocation, ui, openNote, openDailyNote }: Options): { landed: boolean } {
  const { setMode, setNotesView, setOverviewMobileTab } = ui;
  const bootstrapped = useBootstrapped();
  const membershipGated = useMembershipGated();
  const nodes = useAllNodes();
  const homeNodeId = useHomeNodeId();
  const selectedId = useSelectedId();
  const firstRun = useFirstRunLanding();

  // D5 resume-last: capture the PREVIOUS session's last location at first
  // render — useUrlSync mirrors every location to PREFS.lastLocation, so by the time
  // the launch effect runs, THIS boot's (node-less) location has already
  // overwritten the stored one. A state initializer runs before any effect.
  const [savedLastLocation] = useState(() => getPref(PREFS.lastLocation));

  // A launch that names its place (a ?node= link, a place link) has nothing to move: it is where it lands
  // from the first frame.
  const [landed, setLanded] = useState(() => !!initialLocation.nodeId || initialLocation.view !== "notes");
  const [awaitingToday, setAwaitingToday] = useState(false);
  useEffect(() => {
    if (!awaitingToday || landed) return;
    const timer = setTimeout(() => setLanded(true), LANDING_COVER_MAX_MS);
    return () => clearTimeout(timer);
  }, [awaitingToday, landed]);
  const initializedRef = useRef(false);
  useEffect(() => {
    // A cached bootstrap may still contain a deleted/revoked landing target.
    // Wait for the existing membership gate before committing the one-shot pick.
    if (!bootstrapped || membershipGated || initializedRef.current) return;
    // An empty workspace has nothing to land on: show it. If its first notes come later (a brand-new
    // workspace's examples), the pick below still runs then, once.
    if (nodes.length === 0) { setLanded(true); return; }
    // A brand-new workspace is still getting its example notes: land once they are in, not on
    // an empty journal page made in the meantime.
    if (firstRun.phase === "seeding") return;
    initializedRef.current = true;
    // pick() makes the landing's move and then the launch is reported done in the same batch (or, while
    // today's note is on its way, in the same callback that opens it): no frame shows the screen first.
    if (pick()) setLanded(true);
    else setAwaitingToday(true);
  }, [bootstrapped, membershipGated, nodes, homeNodeId, firstRun.phase]); // eslint-disable-line react-hooks/exhaustive-deps -- setSelectedId is stable; effect intentionally keyed on node-set changes

  /** Makes the landing's one-shot move. True when it is done; false when today's note is still on its way
   *  (its callback reports the launch done). */
  function pick(): boolean {
    // A node from the URL (?node=) already seeded selectedId — don't override it
    // with the default pick (surface S2a deep-link). D5's non-clobbering rule:
    // the landing is additive, a deep link always wins. That holds even when the id is not among
    // the notes loaded so far: a board is selected by an id that is no note, and a note made on
    // another device is not in a cached bootstrap yet (dropping such a selection sent every board
    // link and every fresh note link to the landing note instead, 2026-11-17).
    if (selectedId) return true;
    // A PLACE deep link (?view=tasks/website/timeline) is exactly as explicit
    // as ?node= — landing must not clobber it either. (It used to: a cold
    // load on a place URL bounced to the landing note.)
    if (initialLocation.view !== "notes") return true;
    // The first launch of a workspace that came with example notes opens the first one (the
    // welcome). Only this once: it is consumed here, so the 「打開時」 setting rules after.
    if (firstRun.phase === "done") {
      const welcomeId = firstRun.welcomeNoteId;
      consumeFirstRunLanding();
      if (welcomeId && isVisibleNote(nodes, welcomeId)) {
        openNote(welcomeId);
        setOverviewMobileTab("edit");
        return true;
      }
    }
    // D5 — the landing is a per-user SETTING (resume-last by default / today / home).
    // Only the "today" and "home" settings start today's note from here. Resolve an existing daily note from the reconciled projection, including
    // durable local creations. A missing note uses the normal queued writer.
    const landing = getLaunchPreference();
    // The landing is the app choosing where to open, not a page the user went to: it takes the
    // first entry's place. Resuming is the exception — the page left earlier sits above the default
    // screen — and so is a phone, whose first entry is the notes list (the bottom of the notes stack).
    const land = (go: () => void) => navigate(go, { history: landingHistory(landing === "resume") });
    const lastNodeId = savedLastLocation
      ? parseLocation(savedLastLocation, { view: "notes", nodeId: null, lens: "editor" }).nodeId : null;
    const landOnFallback = () => {
      const id = fallbackLandingNote({ nodes }, lastNodeId);
      if (id) land(() => openNote(id));
      return id;
    };
    if (landing === "home") {
      const homeId = homeNodeId;
      if (homeId && isVisibleNote(nodes, homeId)) {
        land(() => openNote(homeId));
        return true;
      }
      // no home set / not visible → fall through to today
    }
    if (landing === "resume") {
      if (savedLastLocation) {
        const loc = parseLocation(savedLastLocation, { view: "notes", nodeId: null, lens: "editor" });
        if (nodeOf({ nodes }, loc.nodeId)) {
          land(() => {
            setSelectedId(loc.nodeId);
            setNotesView(loc.lens);
            setMode(loc.view);
            if (loc.view === "notes") setOverviewMobileTab("edit");
          });
          return true;
        }
        if (loc.view !== "notes") { setMode(loc.view); return true; }
      }
      // Nothing to resume (first use here, or the note is deleted, trashed or no longer readable):
      // the note changed most recently. Today's note is never started for this setting.
      if (landOnFallback()) setOverviewMobileTab("edit");
      return true;
    }
    // Daily notes off (日記 not imported): no today's note to land on, and
    // none is started — the home note when there is one, else the notes
    // screen as it is.
    if (!dailyNotesEnabled()) {
      const homeId = homeNodeId;
      if (homeId && isVisibleNote(nodes, homeId)) land(() => openNote(homeId));
      else landOnFallback();
      return true;
    }
    const existingToday = findDayNode(nodes);
    if (existingToday) {
      land(() => openNote(existingToday.id));
      return true;
    }
    // Finding or starting today's note can take a while (without the spaces list it waits for the
    // server, lib/data/dayNotes). Whatever the person opened or went to meanwhile wins: the landing
    // then does nothing, not even its fallback (2026-11-22: it took over a note an e2e test had just
    // opened, once the personal space was no longer guessed).
    const selectedAtLanding = getSelectedId();
    const entryAtLanding = currentEntryId();
    const stillWanted = () => getSelectedId() === selectedAtLanding && currentEntryId() === entryAtLanding;
    // A database waiting for another device's notes makes nothing on its own (lib/data reads.workspace.waitingForJoin): today's note is
    // then one press away (the empty notes screen and the welcome card), and the landing starts it again from the first time the person wrote.
    void reads.workspace.waitingForJoin().then((waiting) => (waiting ? null : openDailyNote({ announce: false, stillWanted }))).then(id => {
      if (stillWanted()) {
        if (id) setOverviewMobileTab("edit");
        else landOnFallback();
      }
      setLanded(true);
    // openDailyNote reports its own failure (openToday); here it only ends the wait.
    }, () => setLanded(true));
    return false;
  }

  // Two-axis nav (mobile-nav-two-axis): an explicit ?node= deep-link OPENS that
  // note — drill straight into the editor rather than the browse list (a shared/
  // linked note should land on its content). Automatic landing opens its own
  // target after bootstrap; explicit links use the original location here.
  useEffect(() => {
    if (initialLocation.nodeId) {
      setOverviewMobileTab("edit");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- mount-only deep-link drill
  return { landed };
}
