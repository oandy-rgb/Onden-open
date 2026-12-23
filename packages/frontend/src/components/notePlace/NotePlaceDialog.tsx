// 「地點」: paste a Google Maps link, check the name, save. The only way a place gets in (issue #2511): no map picker,
// no typed coordinates. A full link is read here (@onden/markdown readPlaceLink); a share link (maps.app.goo.gl/…) is
// followed by the server (reads.workspace.placeLink), which needs a connection. A link that names no place says why in
// one sentence and keeps what was pasted. The dialog closes only once the write is confirmed — by the server, or kept
// by the write queue (「連線後會存」, never "saved"); a refused write keeps everything (the data layer has said why).
import { useState, type FormEvent } from "react";
import { clampNoteTitle } from "@onden/markdown";
import { encodePlace, PLACE_NAME_MAX, readPlaceLink, type Place, type PlaceLink, type PlaceLinkProblem } from "@onden/markdown/place";
import { addToast, useOnline } from "../../lib/appStore";
import { noteMarkActions, reads, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { untitledTitle } from "../../lib/noteLabel";
import { Button, FieldError, Modal, TextField } from "../ui";
import "./NotePlaceDialog.css";

type Props = { nodeId: string; title: string; place: Place | null; onClose: () => void };
type Problem = PlaceLinkProblem | "unreachable" | "offline";

/** The name a place gets when the link carries none: the note's title, cut to what a place name may hold (a title may
 *  be longer), so a long title never turns 「儲存」 into a silent no-op. */
function nameFromTitle(title: string): string {
  return clampNoteTitle(title.trim(), PLACE_NAME_MAX) || untitledTitle();
}

export default function NotePlaceDialog({ nodeId, title, place, onClose }: Props) {
  const t = useT();
  const online = useOnline();
  const [pasted, setPasted] = useState("");
  const [link, setLink] = useState<PlaceLink | null>(null);
  const [name, setName] = useState(place?.name ?? "");
  const [problem, setProblem] = useState<Problem | null>(null);
  /** The server refused the share link for this note, in the shared words (lib/serverErrors via writeErrors). */
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const say: Record<Problem, string> = {
    no_link: t("There is no link in what you pasted. In Google Maps, tap Share and copy the link."),
    not_google_maps: t("This is not a Google Maps link. Only Google Maps links can be read for now."),
    short_link: t("This share link could not be opened. Try again, or paste the full address from the browser's address bar."),
    no_coordinates: t("This link does not say where the place is. Open the place itself in Google Maps and share that."),
    too_long: t("This link is too long to keep."),
    unreachable: t("Google Maps could not be reached to open this share link. Try again later, or paste the full address from the browser's address bar."),
    offline: t("A share link needs a connection to the server. Connect, or paste the full address from the browser's address bar."),
  };

  async function read(text: string): Promise<PlaceLink | null> {
    const local = readPlaceLink(text);
    if (local.ok) return local.link;
    if (local.reason !== "short_link") { setProblem(local.reason); return null; }
    if (!online) { setProblem("offline"); return null; }
    try {
      const resolved = await reads.workspace.placeLink(nodeId, text);
      if (resolved.ok) return resolved.link;
      setProblem(resolved.reason);
    } catch (error) {
      // The server refused or could not be reached (not Google: that answer is `unreachable` above). Say which, in the
      // shared words (the note not on the server yet, no right to change it, no connection), never "Google is down".
      setRefused(writeErrors.requestMessage(error, t("This share link could not be read for this note. Paste the full address from the browser's address bar.")));
    }
    return null;
  }

  /** Read what was pasted; the place it names, or null with the reason shown. */
  async function check(text: string): Promise<PlaceLink | null> {
    setProblem(null);
    setRefused(null);
    setLink(null);
    if (!text.trim()) return null;
    setBusy(true);
    const found = await read(text);
    setBusy(false);
    if (!found) return null;
    setLink(found);
    if (!name.trim() || name === place?.name) setName(found.name ?? nameFromTitle(title));
    return found;
  }

  async function save(next: Place | null) {
    // Encoded before the write and outside the catch: every value built here fits (names are cut to PLACE_NAME_MAX), so
    // a value `encodePlace` refuses is a bug, not a write failure the data layer has already explained.
    const value = next && encodePlace(next);
    setBusy(true);
    try {
      const result = await noteMarkActions.setPlace(nodeId, value);
      if (result.status === "queued") addToast(writeErrors.queuedMessage(), "info");
      onClose();
    } catch {
      setBusy(false); // the data layer has said why; what was pasted stays
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    // Enter right after typing (no blur yet): read the link first; a link that names no place stops here.
    const found = link ?? await check(pasted);
    if (!found) return;
    const finalName = name.trim() || found.name || nameFromTitle(title);
    await save({ name: finalName, lat: found.lat, lng: found.lng, url: found.url });
  };

  return (
    <Modal label={t("Place")} className="confirm-dialog-backdrop" busy={busy} onClose={onClose}>
      <form className="confirm-dialog ui-surface--modal note-place-dialog" data-testid="note-place-dialog" onSubmit={(e) => void submit(e)}>
        <h3 className="confirm-dialog-title">{t("Place")}</h3>
        {place && <p className="confirm-dialog-message">{t("Now: {name}", { name: place.name })}</p>}
        <label className="confirm-dialog-message note-place-field">
          <span>{t("Google Maps link")}</span>
          <TextField value={pasted} disabled={busy} data-place-link
            placeholder="https://maps.app.goo.gl/…"
            onChange={(e) => { setPasted(e.target.value); setLink(null); setProblem(null); setRefused(null); }}
            onPaste={(e) => { const text = e.clipboardData.getData("text"); if (text) { e.preventDefault(); setPasted(text); void check(text); } }} />
        </label>
        {(problem || refused) && <FieldError>{problem ? say[problem] : refused}</FieldError>}
        {link && (
          <label className="confirm-dialog-message note-place-field">
            <span>{t("Name")}</span>
            <TextField value={name} disabled={busy} maxLength={PLACE_NAME_MAX} data-place-name onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <div className="confirm-dialog-actions">
          {place && <Button type="button" variant="danger" disabled={busy} onClick={() => void save(null)}>{t("Remove place")}</Button>}
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={busy || (!link && !pasted.trim())}>{t("Save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
