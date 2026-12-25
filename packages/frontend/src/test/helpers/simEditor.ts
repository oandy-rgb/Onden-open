// The note editor of one simulated device: a person opens a note, waits for its text, then types.
//
// Everything here is the app's own path (lib/data/drafts.ts over draftActions.ts, syncEngine.hydrateNode), wired the way
// the app's components wire it: the selected note's draft is seeded once its body is loaded and follows the note's row
// (hooks/useOverviewMode.ts), a missing body is fetched (components/BuilderWorkspace.tsx), and leaving the page sends
// what is unsent. The draft, its merge base and what a save sends are the product's; nothing of them is kept here.
//
// const editor = editorOf(world, tab);
// if (await editor.open(id)) await editor.type(id, `${editor.text(id)}\nmore`);
//
// Like tabWorld.ts, no app module is imported at the top level: the tab's own modules are used.

import { nodeNeedsBody } from "../../lib/api";
import type { RealBackendWorld } from "./realBackendWorld";
import { tabContext, type Tab } from "./tabWorld";

/** What the person is told about what they typed: the server has it, it waits in the queue, or it was refused. */
export type Saved = "accepted" | "queued" | "refused";

export type SimEditor = {
  /** Open the note and wait for its text. False when it cannot be had now (offline with no stored body, or the note went away). */
  open(id: string): Promise<boolean>;
  /** The note open in the editor and the text it shows; null when none is loaded. */
  shown(): { id: string; text: string; refused: boolean } | null;
  /** The editor's text becomes `markdown`, and the save the autosave would make starts now. */
  type(id: string, markdown: string): Promise<Saved>;
};

const editors = new WeakMap<Tab, SimEditor>();

export function editorOf(world: RealBackendWorld, tab: Tab): SimEditor {
  let editor = editors.get(tab);
  if (!editor) editors.set(tab, (editor = install(world, tab)));
  return editor;
}

/** The editor a page already has, without making one. */
export const editorIfOpen = (tab: Tab): SimEditor | undefined => editors.get(tab);

function install(world: RealBackendWorld, tab: Tab): SimEditor {
  const { appStore, drafts, syncEngine, pageHide } = tab.mods;
  const run = <T>(fn: () => T): T => tabContext.run(tab, fn);
  const selected = () => appStore.selectSelectedNode(appStore.getAppState());
  let seeded = "";
  let followed = "";
  // The two effects of useOverviewMode, keyed as they are there.
  const render = () => {
    if (tab.dead) return;
    const node = selected();
    const loaded = node && !nodeNeedsBody(node);
    const seed = `${node?.id}|${!!node && !loaded}`;
    const row = `${node?.id}|${node?.markdown}|${node?.title}`;
    const reseed = seed !== seeded;
    const changed = row !== followed;
    seeded = seed;
    followed = row;
    if (reseed) run(() => drafts.drafts.reset(loaded ? node : null));
    if (changed) run(() => drafts.drafts.applyRemote(node));
  };
  run(() => {
    appStore.subscribeApp(() => queueMicrotask(render));
    pageHide.onPageHide(() => { void drafts.drafts.flush({ keepalive: true }); });
  });

  const shown: SimEditor["shown"] = () => {
    const id = appStore.getAppState().selectedId;
    const draft = id ? drafts.drafts.read(id) : null;
    return id && draft ? { id, text: draft.markdown, refused: appStore.getAppState().saveStatus === "rejected" } : null;
  };

  return {
    shown,
    async open(id) {
      run(() => appStore.setSelectedId(id));
      run(render);
      if (shown()?.id === id) return true;
      // The body is still on the server: the app fetches it, and the person waits for that one read. The rest of the
      // wire stays where it is.
      void world.start(tab, () => syncEngine.hydrateNode(id));
      const read = new RegExp(`^/api/nodes/${id}(\\?|$)`);
      for (let i = 0; i < 40; i++) {
        await world.pump(5, i);
        if (shown()?.id === id) return true;
        const request = tab.online ? world.backend.open.find((r) => r.tab === tab && !r.abandoned && r.method === "GET" && read.test(r.path)) : undefined;
        if (request) await world.backend.respond(request, "deliver");
      }
      return false;
    },
    async type(id, markdown) {
      run(() => drafts.drafts.type(id, { markdown }));
      const ok = await run(() => drafts.drafts.flush());
      if (!ok) return "refused";
      return appStore.getAppState().selectedId === id && appStore.getAppState().saveStatus === "queued" ? "queued" : "accepted";
    },
  };
}
