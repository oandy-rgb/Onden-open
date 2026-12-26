import { Suspense, type ComponentProps } from "react";
import { useBoardCodeMissing, useBoardControllerReady } from "../hooks/boardController";
import { lazyWithReload } from "../lib/lazyWithReload";
import BoardCodeMissing from "./BoardCodeMissing";

const KnowledgeWorkspace = lazyWithReload(() => import("./KnowledgeWorkspace"));

type Props = Omit<ComponentProps<typeof KnowledgeWorkspace>, "board" | "actions">;

/** The board screen: waits until the board's hooks have published, or says why they will not. It waits behind its
 *  own Suspense: a screen that suspended as a whole would not be mounted, so would never hear that they will not. */
export default function BoardScreen(props: Props) {
  const missing = useBoardCodeMissing();
  if (missing) return <BoardCodeMissing />;
  return <Suspense fallback={<div className="lazy-loading-pane" />}><ReadyBoard {...props} /></Suspense>;
}

function ReadyBoard(props: Props) {
  const { board, actions } = useBoardControllerReady();
  return <KnowledgeWorkspace board={board} actions={actions} {...props} />;
}
