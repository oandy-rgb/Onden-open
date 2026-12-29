/** Runs `flush` when the page is going away: `pagehide` covers close and
 *  navigation, `visibilitychange` to hidden covers a mobile app switch (where
 *  pagehide may never fire before the process is killed). Returns the undo. */
export function onPageHide(flush: () => void): () => void {
  const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

/** The page goes into the browser's back/forward cache (`pagehide` with `persisted`) and later comes back from it
 *  (`pageshow` with `persisted`). A page kept there is frozen but keeps what it took — its Web Locks, its workers —
 *  so the app's pages treat `leave` as being closed and `back` as being opened again (components/BuilderWorkspace.tsx;
 *  the browser app's shell adds its tab lock and backend worker, docs/architecture/browser-app.md §3). Saving on the way out stays `onPageHide`'s.
 *  Returns the undo. */
export function onPageCached({ leave, back }: { leave: () => void; back: () => void }): () => void {
  const onHide = (event: PageTransitionEvent) => { if (event.persisted) leave(); };
  const onShow = (event: PageTransitionEvent) => { if (event.persisted) back(); };
  window.addEventListener("pagehide", onHide);
  window.addEventListener("pageshow", onShow);
  return () => {
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("pageshow", onShow);
  };
}

/** The browser's own "leave this page?" question, asked only while `shouldWarn()` is true (the temporary session has
 *  writing that was not downloaded). The browser shows its fixed wording; a page cannot change it. Returns the undo. */
export function warnBeforeLeaving(shouldWarn: () => boolean): () => void {
  const ask = (event: BeforeUnloadEvent) => {
    if (!shouldWarn()) return;
    event.preventDefault();
    event.returnValue = ""; // older engines read this instead of preventDefault
  };
  window.addEventListener("beforeunload", ask);
  return () => window.removeEventListener("beforeunload", ask);
}
