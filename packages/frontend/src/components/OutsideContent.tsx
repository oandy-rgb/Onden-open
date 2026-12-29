// Words an AI wrote that nobody has accepted (MarkdownRenderer `aiAnswer`) must fetch nothing from outside on their
// own, so whatever in MarkdownRenderer is about to request an address (an
// image, a player, an embedded video) puts itself inside <Outside> with that address; under `HoldOutside` the reader
// sees the address and a button instead, and nothing is mounted until it is pressed. Only two things load by
// themselves: a `data:`/`blob:` address, which names no one, and a file uploaded to Onden.
// Mermaid draws from text in its own sealed frame (lib/drawDiagram); a program runs only when Run is pressed.

import { createContext, useContext, useState, type ReactNode } from "react";
import { MEDIA_URL_PREFIX } from "@onden/markdown";
import { pageOrigin } from "../lib/pageUrl";
import { useT } from "../lib/i18n";
import { Button } from "./ui";

/** True inside text whose outside addresses wait for the reader. */
export const HoldOutside = createContext(false);

function isOutside(address: string): boolean {
  try {
    const url = new URL(address, pageOrigin());
    if (url.protocol === "data:" || url.protocol === "blob:") return false;
    return !(url.origin === pageOrigin() && url.pathname.startsWith(MEDIA_URL_PREFIX));
  } catch {
    return true;
  }
}

/** `children`, which request `addresses` once mounted. */
export function Outside({ addresses, children }: { addresses: ReadonlyArray<string | undefined>; children: ReactNode }) {
  const t = useT();
  const hold = useContext(HoldOutside);
  const [asked, setAsked] = useState<string | null>(null);
  const outside = hold ? [...new Set(addresses.filter((a): a is string => !!a && isOutside(a)))].join("\n") : "";
  if (outside === "" || asked === outside) return <>{children}</>;
  return (
    <span className="md-outside">
      <span className="md-outside-address">{outside}</span>
      <Button size="sm" variant="secondary" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setAsked(outside); }}>{t("Load")}</Button>
    </span>
  );
}
