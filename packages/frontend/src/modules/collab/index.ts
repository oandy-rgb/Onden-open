// Live editing together (共同編輯, experiment) — a built-in module, frontend side of backend modules/collab. Registration only:
// the editor part (the session, the carets, the strip) is a lazy companion of the note editor, fetched only when the server was
// started with ONDEN_REALTIME_COLLAB=1 (then the bootstrap carries `features.realtime_collab`, appStore liveEditingOffered). Otherwise nothing
// of it is ever downloaded and the editor behaves exactly as before.
import { lazyWithReload } from "../../lib/lazyWithReload";
import { useLiveEditingOffered } from "../../lib/appStore";
import type { BuiltInModule } from "../types";

export const collabModule: BuiltInModule = {
  id: "collab",
  noteEditorCompanion: {
    useActive: useLiveEditingOffered,
    Component: lazyWithReload(() => import("./CollabBridge")),
  },
};
