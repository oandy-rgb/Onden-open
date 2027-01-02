import { Suspense, useEffect, useState } from "react";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { addToast, useOnline, useTagRows, useAllNodes } from "../../lib/appStore";
import { useTasksEnabled } from "../../hooks/useModuleFilter";
import type { PaletteWiring } from "./PaletteHost";
import type { CreateFn } from "../../hooks/useNodeCreation";
import type { useSettingsDialog } from "../../hooks/useSettingsDialog";
import FailedWriteRecovery from "../FailedWriteRecovery";
import OptionalPartBoundary from "../OptionalPartBoundary";
import { MissingPartsAsToast } from "../MissingPart";
import { FocusHost, QuickAddTask, QuickCapture, TaskSheetHost } from "../../modules";
import { useIncomingShare, type RawShare } from "../../lib/share";
import { loadShortcutsCheatsheet, loadTimeZoneAsk } from "../lateShell";
import ToastStack from "../ToastStack";
import { useTextStyleSheet } from "../../lib/textStyleRequest";
import { useStopKeepingRequest } from "../../lib/stopKeepingRequest";
import type { HandoffScreen } from "../../lib/ownCopyHandoff";
import { hostKind } from "../../lib/hostCapabilities";

// Self-managed overlays nobody needs at first paint (components/lateShell.ts).
const ShortcutsCheatsheet = lazyWithReload(loadShortcutsCheatsheet, { floats: true });
const TimeZoneAsk = lazyWithReload(loadTimeZoneAsk, { floats: true });
const CreateSheet = lazyWithReload(() => import("../CreateSheet"), { floats: true });
import type { CreateSheetRequest } from "../CreateSheet";
const SettingsModal = lazyWithReload(() => import("../../settings/SettingsModal"), { floats: true });
const NoteTextStyleSheet = lazyWithReload(() => import("../../settings/NoteTextStyleSheet"), { floats: true });
const StopKeepingDialog = lazyWithReload(() => import("../../settings/StopKeepingCopy"), { floats: true });
const OwnCopyHandoffCover = lazyWithReload(() => import("../../settings/OwnCopyHandoffCover"), { floats: true });
// Not on the first screen: fetched when the palette first opens (and warmed for offline by lib/offlineWarmup.ts).
const PaletteHost = lazyWithReload(() => import("./PaletteHost"), { floats: true });

type Props = {
  palette: PaletteWiring;
  settings: ReturnType<typeof useSettingsDialog>;
  /** What a mobile share arrived with in the URL (GET Web Share Target); the
   *  POSTed and Android shares come from the share inbox. */
  sharedDraft: RawShare | null;
  /** The page was opened on `?capture=1`: the capture box opens, empty if nothing was shared. */
  openCapture: boolean;
  /** The shared create entry: quick capture's other kinds and its 「更多…」. */
  create: CreateFn;
  /** Open a tag's page (Settings › 模組 lists tags left by removed modules). */
  onOpenTag: (id: string) => void;
  /** Open a note (Settings › Skills lists the person's skill notes; the focus
   *  timer's 「到編輯器裡寫」). */
  onOpenNote: (id: string) => void;
  refresh: () => Promise<void>;
};

/** On a server page: this browser is changing to keeping its own copy (lib/ownCopyServerPage.ts). Fetched after the page is up, and while
 *  there is still a network to fetch it over. */
function useOwnCopyHandoff(): { screen: HandoffScreen; close: () => void } {
  const [screen, setScreen] = useState<HandoffScreen>({ kind: "none" });
  useEffect(() => {
    if (hostKind() !== "server") return;
    let stop: (() => void) | undefined;
    let over = false;
    void import("../../lib/ownCopyServerPage").then((page) => { if (!over) stop = page.watchOwnCopyChange(setScreen); }, () => undefined);
    return () => { over = true; stop?.(); };
  }, []);
  return { screen, close: () => setScreen({ kind: "none" }) };
}

/** The shell's dialogs and floating layers, shown over every mode. */
export default function WorkspaceOverlays({ palette, settings, sharedDraft, openCapture, create, onOpenTag, onOpenNote, refresh }: Props) {
  const online = useOnline();
  const textStyle = useTextStyleSheet();
  const stopKeeping = useStopKeepingRequest();
  const handoff = useOwnCopyHandoff();
  const tasksOn = useTasksEnabled();
  const nodes = useAllNodes();
  const tags = useTagRows();
  // Quick capture's 「更多…」 is the create sheet (its other kinds, the icons by its box, are the sheet's: modules/capture).
  const [createSheet, setCreateSheet] = useState<CreateSheetRequest | null>(null);
  // Once opened, the palette stays mounted (it keeps its closing state).
  const [paletteSeen, setPaletteSeen] = useState(false);
  if (palette.state.paletteOpen && !paletteSeen) setPaletteSeen(true);
  // 「分享 → Onden」: every share opens quick capture prefilled.
  const share = useIncomingShare(sharedDraft, online);
  return (
    <MissingPartsAsToast>
      {/* Toast notifications — self-subscribed overlay (H4) */}
      <ToastStack />

      {/* 旅行時詢問: the owner's device is in another time zone (a quiet card). */}
      <OptionalPartBoundary part="TimeZoneAsk"><Suspense fallback={null}><TimeZoneAsk /></Suspense></OptionalPartBoundary>

      {/* Keyboard cheatsheet — self-managed overlay; owns its open state via a
          window "?" listener (lib/shortcuts), so it just needs to be mounted. */}
      <OptionalPartBoundary part="ShortcutsCheatsheet"><Suspense fallback={null}><ShortcutsCheatsheet /></Suspense></OptionalPartBoundary>

      {/* Persistent recovery for writes the offline queue couldn't persist —
          keeps the lost content visible + retryable instead of a toast that
          vanishes (data-loss trust on the mobile capture path). */}
      <FailedWriteRecovery />

      {paletteSeen && (
        <Suspense fallback={null}>
          <PaletteHost state={palette.state} options={palette.options} />
        </Suspense>
      )}

      <QuickCapture
        online={online}
        nodes={nodes}
        tags={tags ?? []}
        share={share}
        create={create}
        onMore={() => setCreateSheet({ kind: "note" })}
        onRefresh={refresh}
        initialDraft={openCapture ? "" : null}
      />
      {createSheet && <Suspense fallback={null}><CreateSheet create={create} request={createSheet} presentation="sheet" onClose={() => setCreateSheet(null)} /></Suspense>}
      {tasksOn && <QuickAddTask />}
      <TaskSheetHost online={online} onSelectNode={onOpenNote} onRefresh={() => { void refresh(); }} onError={(message) => addToast(message, "error")} />
      <FocusHost onOpenNote={onOpenNote} />

      {textStyle.open && <Suspense fallback={null}><NoteTextStyleSheet trigger={textStyle.trigger} onClose={textStyle.close} /></Suspense>}
      {settings.open && (
        <Suspense fallback={null}>
          <SettingsModal
            key={settings.tab ?? "default"}
            initialTab={settings.tab}
            online={online}
            onClose={settings.closeSettings}
            onImportDone={() => { void refresh(); }}
            onConnect={settings.connected}
            onOpenTag={onOpenTag}
            onOpenNote={onOpenNote}
            // the next step after making a space: the same choices as every 新增, the new note starting in that space
            onNewNoteInSpace={(spaceId) => setCreateSheet({ kind: "note", spaceId })}
          />
        </Suspense>
      )}
      {/* after Settings, so it stands over it; outside it, so it stays when Settings redraws */}
      {stopKeeping.hubUrl !== null && <Suspense fallback={null}><StopKeepingDialog hubUrl={stopKeeping.hubUrl} onClose={stopKeeping.close} /></Suspense>}
      {handoff.screen.kind !== "none" && <Suspense fallback={null}><OwnCopyHandoffCover screen={handoff.screen} onClose={handoff.close} /></Suspense>}
    </MissingPartsAsToast>
  );
}
