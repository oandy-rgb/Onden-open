// Parts of the boot shell that load on use: the open ⋯ of a note (components/NoteActionsMenu) and the device
// notices' wording (components/DeviceNoticesShown). React.lazy suspends the first time such a part is drawn and
// draws it at once from then on, so a test that expects it right after a click or a render would see nothing the
// first time. A test file that draws one does, once:
//   beforeAll(loadNoteActionsMenu)    — or beforeAll(loadDeviceNoticesShown)
// after which the part draws at once, as it did when it was in the boot JS. The part's module and the zh-TW late
// wording it now uses are loaded first (cold module loads, slow on a busy machine), so the bounded wait below covers
// only the drawing, and a test in zh-TW does not see English while the late half is still on its way.
import { Suspense, type ReactElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import DeviceNotices from "../../components/DeviceNotices";
import NoteActions from "../../components/NoteActions";
import { resetAppState } from "../../lib/appStore";
import { noteActionList, noteActionView } from "../../lib/data";
import { dictionariesReady, setLocalePref } from "../../lib/i18n";

async function drawOnce(load: () => Promise<unknown>, ui: ReactElement, open: () => void, ready: () => Element | null): Promise<void> {
  setLocalePref("zh-TW");
  await Promise.all([load(), dictionariesReady()]);
  setLocalePref("system");
  const view = render(<Suspense fallback={null}>{ui}</Suspense>);
  open();
  await waitFor(() => { if (!ready()) throw new Error("the lazy part has not drawn yet"); });
  view.unmount();
}

export async function loadNoteActionsMenu(): Promise<void> {
  const note = { id: "warm", node_type: "content", parent_id: null, markdown: "" } as const;
  const actions = noteActionView(noteActionList(note, { canEdit: true, online: true, hasVersions: false, commands: [] }));
  const none = () => {};
  // The menu's counts (NoteStatsBlock, with the Markdown parser) load when a menu with `stats` opens: loaded here too.
  const load = () => Promise.all([import("../../components/NoteActionsMenu"), import("../../components/NoteStatsBlock")]);
  await drawOnce(load, <NoteActions actions={actions} onDuplicate={none} onExport={none} onDelete={none} />,
    () => fireEvent.click(screen.getByTitle("More actions")), () => document.querySelector("[role=menu]"));
}

export async function loadDeviceNoticesShown(): Promise<void> {
  resetAppState({ localCopy: "none" });
  try { await drawOnce(() => import("../../components/DeviceNoticesShown"), <DeviceNotices />, () => {}, () => document.querySelector(".device-notices")); }
  finally { resetAppState(); }
}
