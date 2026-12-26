import { Suspense, useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { boardController } from "../hooks/boardController";
import { useOnline } from "../lib/appStore";
import { onAppResume } from "../lib/appResume";
import { lazyWithReload } from "../lib/lazyWithReload";
import OptionalPartBoundary from "./OptionalPartBoundary";

// The board's hooks (hooks/boardController): loaded right after the first paint, not in the boot JS. Its file may
// not be on this page (a failed request, or offline right after a deploy): the notes stay, the board says why,
// and the file is asked for once more each time the connection comes back.
const load = () => lazyWithReload(() => import("./BoardController"));
const first = load();

type Props = ComponentProps<typeof first>;

export default function BoardControllerLoader(props: Props) {
  // A lazy component keeps its failure, so asking again needs a new one.
  const [{ attempt, Controller }, setLoading] = useState({ attempt: 0, Controller: first });
  const retry = useCallback(() => {
    if (!boardController.codeMissing()) return;
    boardController.setCodeMissing(false);
    setLoading((last) => ({ attempt: last.attempt + 1, Controller: load() }));
  }, []);
  // Either kind of return: the browser's network, or the server the app had lost.
  useEffect(() => onAppResume(retry, ["online"]), [retry]);
  const online = useOnline();
  const wasOnline = useRef(online);
  useEffect(() => {
    const back = online && !wasOnline.current;
    wasOnline.current = online;
    if (back) retry();
  }, [online, retry]);
  useEffect(() => () => boardController.setCodeMissing(false), []);
  return (
    <OptionalPartBoundary key={attempt} part="BoardController" onMissing={() => boardController.setCodeMissing(true)}>
      <Suspense fallback={null}><Controller {...props} /></Suspense>
    </OptionalPartBoundary>
  );
}
