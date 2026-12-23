// One recovery surface for unconfirmed input and queued changes the server
// rejected. Only unconfirmed input can be requeued here; a known refusal needs
// a user's new decision, not another automatic attempt at the same operation.

// This part is in the boot JS and always mounted, so no failure goes unheard; the cards load beside it.

import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import OptionalPartBoundary from "./OptionalPartBoundary";
import { useT } from "../lib/i18n";
import { Button, TopLayerPortal, layerClass } from "./ui";
import { addToast } from "../lib/appStore";
import { writeErrors } from "../lib/data";
// Direct import: through the index Rollup warns of a cross-chunk cycle (lib/data/index.ts re-exports sync.ts).
// eslint-disable-next-line onden/module-entry
import { dataSync, recovery } from "../lib/data/sync";
import type { OfflineQueueFailedDetail } from "../lib/data";
import { lazyWithReload } from "../lib/lazyWithReload";
import { onWindow } from "../lib/globalEvents";
// Here, not beside the cards: the notice for cards that did not load is drawn with it too.
import "./FailedWriteRecovery.css";

const loadCards = () => import("./FailedWriteRecoveryCards");
const Cards = lazyWithReload(loadCards);

// The cards file did not load (the preload failed, then the connection went): the changes are still kept, and this
// plain notice says so and loads the cards again. Its wording is in the boot dictionary, like the rest of this part.
function CardsMissing({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <TopLayerPortal>
      <div className={`${layerClass.fixed} failed-write-recovery`} role="alert">
        <div className="fwr-card ui-surface--float">
          <span className="fwr-title">{t("Some changes were not saved. They are kept, but the recovery panel could not load.")}</span>
          <div className="fwr-actions"><Button type="button" variant="secondary" onClick={onRetry}>{t("Load again")}</Button></div>
        </div>
      </div>
    </TopLayerPortal>
  );
}

export default function FailedWriteRecovery() {
  const lost = useSyncExternalStore(recovery.subscribe, recovery.list, recovery.list);
  const [collapsed, setCollapsed] = useState(false);
  // A lazy component keeps its failure, so loading again needs a new one.
  const [cards, setCards] = useState({ attempt: 0, Cards });

  // Fetched as soon as the workspace is up, not when the first card is due: that moment is often one with no connection.
  useEffect(() => { void loadCards().catch(() => null); }, []);

  useEffect(() => {
    void recovery.refresh().catch(error => writeErrors.report(error, addToast));
    function onFailed(event: Event) {
      const detail = (event as CustomEvent<OfflineQueueFailedDetail>).detail;
      if (detail) recovery.remember(detail);
    }
    return onWindow(dataSync.QUEUE_FAILED_EVENT, onFailed);
  }, []);

  if (lost.length === 0) return null;
  const retry = () => setCards(({ attempt }) => ({ attempt: attempt + 1, Cards: lazyWithReload(loadCards) }));
  return (
    <OptionalPartBoundary key={cards.attempt} part="FailedWriteRecovery" fallback={<CardsMissing onRetry={retry} />}>
      <Suspense fallback={null}><cards.Cards lost={lost} collapsed={collapsed} onCollapse={setCollapsed} /></Suspense>
    </OptionalPartBoundary>
  );
}
