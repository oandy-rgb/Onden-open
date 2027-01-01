import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t, useT } from "../lib/i18n";
import { addToast, dismissToast } from "../lib/appStore";
import { MissingPartContext, chunkFailureNotice } from "../lib/lazyWithReload";
import { pageNeedsUpdate } from "../lib/newVersion";
import ReloadPart, { reloadForPart } from "./ReloadPart";
import "./RegionErrorBoundary.css";

// What the open workspace shows where a screen's file did not arrive (lib/lazyWithReload asks for it again when the
// connection or the person comes back). Only that spot answers: the bars, the side panels and the note stay.

/** The sentence for a part that cannot be opened; an update that removed the file says so instead. */
function notice(): { title: string; body: string } {
  return pageNeedsUpdate() ? chunkFailureNotice() : {
    title: t("This part can't be opened right now"),
    body: t("It opens by itself when you're back online. Your notes are safe."),
  };
}

/** A row lower than this is a bar: the message beside its buttons would push them aside. */
const BAR_PX = 120;

/** Whether the message, as drawn, sticks out of the spot that holds it or stands in a low row beside other things.
 *  Wrappers holding nothing else are looked through. A column that grows with it is fine, as is anything not laid out. */
function cramped(message: HTMLElement): boolean {
  let box = message;
  while (box.parentElement && box.parentElement.children.length === 1) box = box.parentElement;
  const spot = box.parentElement;
  if (!spot) return false;
  const style = getComputedStyle(spot);
  const drawn = message.getBoundingClientRect();
  const room = spot.getBoundingClientRect();
  if (!/auto|scroll/.test(style.overflowY) && drawn.height > 0 && (drawn.top < room.top - 1 || drawn.bottom > room.bottom + 1)) return true;
  if (!style.display.includes("flex") || style.flexDirection.startsWith("column")) return false;
  return [...spot.children].every((other) => other === box || other.getBoundingClientRect().height < BAR_PX);
}

/** Says it in the part's own spot, or as a toast when the spot cannot hold it: a toolbar row keeps its shape. */
function MissingInPlace() {
  useT(); // redraws when the language arrives
  const message = useRef<HTMLDivElement>(null);
  const [toast, setToast] = useState(false);
  useLayoutEffect(() => { if (message.current && cramped(message.current)) setToast(true); }, []); // before paint
  if (toast) return <MissingToast />;
  const { title, body } = notice();
  return (
    <div ref={message} className="region-error-boundary" role="status">
      <p>{title}</p>
      <p>{body}</p>
      <ReloadPart />
    </div>
  );
}

/** A dialog or a floating layer has no place of its own to say it in: a notice with the reload, up as long as the
 *  part is missing. */
function MissingToast() {
  const id = useId();
  useEffect(() => {
    const { title, body } = notice();
    const say = (message: string) => addToast(message, "info", {
      label: t("Reload"),
      onClick: () => void reloadForPart().then((why) => { if (why) say(why); }),
    }, { id, sticky: true });
    say(`${title} ${body}`);
    return () => dismissToast(id);
  }, [id]);
  return null;
}

const IN_PLACE = { place: MissingInPlace, layer: MissingToast };
const TOAST = { place: MissingToast, layer: MissingToast };

export function MissingPartsInPlace({ children }: { children: ReactNode }) {
  return <MissingPartContext.Provider value={IN_PLACE}>{children}</MissingPartContext.Provider>;
}

export function MissingPartsAsToast({ children }: { children: ReactNode }) {
  return <MissingPartContext.Provider value={TOAST}>{children}</MissingPartContext.Provider>;
}
