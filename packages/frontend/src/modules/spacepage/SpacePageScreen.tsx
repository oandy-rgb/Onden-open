// The page of one space: its name, its members, one row per feature it uses, the notes the person hid from the tree
// (HiddenNotes), and below them the features it could add.
// Listing a feature or not is the space's (lib/spaces spacePageLists), changed by whoever manages the space; it deletes
// nothing and changes nobody's access. The address is `<space>`, `<space>.<feature>` (that feature's page) or
// `<space>.hidden` (the hidden notes).

import { useContext, useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, MoreHorizontal, Plus, Users } from "lucide-react";
import { confirmDialog } from "../../components/ConfirmDialog";
import EmptyState from "../../components/EmptyState";
import { PhonePageHead, type PhoneHeadMenuEntry } from "../../components/phone";
import { Button, Menu, MenuItem, Pressable, usePopover } from "../../components/ui";
import { useModuleFilter } from "../../hooks/useModuleFilter";
import { addToast, getTags, getNodes } from "../../lib/appStore";
import { canManageSpace } from "../../lib/capabilities";
import { writeErrors } from "../../lib/data";
import { featureNotesOf } from "../../lib/featureNotes";
import { navigate } from "../../lib/historyIntent";
import { useT } from "../../lib/i18n";
import { PanePageContext, setModuleAddress, useModuleAddress } from "../../lib/moduleAddress";
import { openSpacesAndMembers } from "../../lib/settingsRequest";
import { spaceApi } from "../../lib/spaceApi";
import { refreshSpaces, spaceLabel, spacePageLists, useSpaces, type Space } from "../../lib/spaces";
import { loadSpaceFeatures } from "../index";
import type { ModuleScreenProps } from "../types";
import { HiddenNotesList, HiddenNotesRow, useHiddenNotes } from "./HiddenNotes";
import "./SpacePageScreen.css";

type Feature = Awaited<ReturnType<typeof loadSpaceFeatures>>[number];

/** The imported modules' rows; null while their files load. */
function useSpaceFeatures(): Feature[] | null {
  const isImported = useModuleFilter();
  const [features, setFeatures] = useState<Feature[] | null>(null);
  useEffect(() => {
    let alive = true;
    void loadSpaceFeatures(isImported).then((loaded) => { if (alive) setFeatures(loaded); });
    return () => { alive = false; };
  }, [isImported]);
  return features;
}

export default function SpacePageScreen({ online, onOpenNode, onOpenView }: ModuleScreenProps) {
  const t = useT();
  const features = useSpaceFeatures();
  const { spaces, loaded } = useSpaces(online);
  const pane = useContext(PanePageContext);
  const [spaceId, featureId] = (useModuleAddress() ?? "").split(".");
  // No space named (「上次看到的地方」 keeps the page, not where in it): the person's own.
  const space = spaces.find((s) => (spaceId ? s.id === spaceId : s.kind === "personal"));
  const hiddenNotes = useHiddenNotes(spaces, space);
  const goTo = (address: string) => navigate(() => {
    if (pane) pane.change({ ...pane.page, moduleAddress: address });
    else setModuleAddress(address);
  }, { history: "push" });

  if (!space || !features) {
    return <section className="space-page phone-page-fade"><EmptyState size="inline" title={loaded && !space ? t("This space is not available.") : t("Loading…")} /></section>;
  }
  const name = spaceLabel(space);
  const inside = features.find((f) => f.id === featureId)?.spaceFeature;
  // A page of its own under the space's: a feature's, or the hidden notes.
  const subPage = (title: string, body: ReactNode) => (
    <>
      <PhonePageHead title={title} />
      <section className="space-page phone-page-fade">
        <Button type="button" variant="ghost" size="sm" className="space-page-back" onClick={() => goTo(space.id)}>
          <ChevronLeft size={16} aria-hidden="true" /> {name}
        </Button>
        <h1 className="space-page-title">{title}</h1>
        {body}
      </section>
    </>
  );

  if (inside?.Page) {
    const Page = inside.Page;
    return subPage(t(inside.label), <Page spaceId={space.id} onOpenNode={onOpenNode} />);
  }
  if (featureId === "hidden") return subPage(t("Hidden notes"), <HiddenNotesList notes={hiddenNotes} onOpenNode={onOpenNode} />);

  const open = (feature: Feature) => {
    if (feature.spaceFeature.Page) goTo(`${space.id}.${feature.id}`);
    else feature.spaceFeature.open(space.id, { spaceIds: spaces.map((s) => s.id), openView: (id) => onOpenView?.(id) });
  };
  const listed = features.filter((f) => spacePageLists(space, { id: f.id, inShared: f.spaceFeature.inShared }));
  const others = features.filter((f) => !listed.includes(f));
  // What takes a row off the page stands apart from the rows, which only open.
  const menu: PhoneHeadMenuEntry[] = canManageSpace(space) && online
    ? listed.map((feature) => ({ id: feature.id, label: t("Stop listing {name}", { name: t(feature.spaceFeature.label) }), onSelect: () => void stopListing(space, feature, t) }))
    : [];

  return (
    <>
      <PhonePageHead title={name} menu={menu} />
      <section className="space-page phone-page-fade">
        <div className="space-page-head">
          <h1 className="space-page-title">{name}</h1>
          {menu.length > 0 && <HeadMenu entries={menu} />}
        </div>
        <ul className="space-page-list">
          <li className="space-page-row">
            <Pressable type="button" className="space-page-open" onClick={() => openSpacesAndMembers(space.id)}>
              <Users size={20} aria-hidden="true" />
              <span className="space-page-name phone-list-text">{t("Members and permissions")}</span>
              <ChevronRight size={20} aria-hidden="true" className="space-page-chevron" />
            </Pressable>
          </li>
          {listed.map((feature) => <FeatureRow key={feature.id} space={space} feature={feature} onOpen={() => open(feature)} />)}
          {hiddenNotes.length > 0 && <HiddenNotesRow count={hiddenNotes.length} onOpen={() => goTo(`${space.id}.hidden`)} />}
        </ul>
        {canManageSpace(space) && others.length > 0 && (
          <ul className="space-page-list space-page-add">
            {others.map((feature) => <AddRow key={feature.id} space={space} feature={feature} online={online} />)}
          </ul>
        )}
      </section>
    </>
  );
}

async function setListed(spaceId: string, featureId: string, listed: boolean): Promise<void> {
  try {
    await spaceApi.update(spaceId, { capabilities: { [`page:${featureId}`]: listed } });
    await refreshSpaces();
  } catch (error) {
    writeErrors.report(error, addToast);
  }
}

async function stopListing(space: Space, feature: Feature, t: ReturnType<typeof useT>): Promise<void> {
  const name = t(feature.spaceFeature.label);
  const whose = featureNotesOf({ nodes: getNodes(), tags: getTags(), spaces: [space] });
  const notes = getNodes().filter((note) => {
    const claim = whose(note);
    return !note.deleted_at && claim?.feature === feature.id && claim.spaceId === space.id;
  }).length;
  const ok = await confirmDialog(
    notes ? t("“{name}” will no longer be listed here. Its {n} notes are kept.", { name, n: notes }) : t("“{name}” will no longer be listed here. Nothing is deleted.", { name }),
    { confirmLabel: t("Stop listing") },
  );
  if (ok) await setListed(space.id, feature.id, false);
}

/** The page's ⋯ on a computer; a phone's is in its head. */
function HeadMenu({ entries }: { entries: readonly PhoneHeadMenuEntry[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const popover = usePopover<HTMLButtonElement>({ open, onClose: () => setOpen(false), placement: "bottom-end" });
  return (
    <>
      <Button ref={popover.anchor} type="button" variant="icon" size="sm" aria-label={t("More actions")} title={t("More actions")}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <MoreHorizontal size={20} aria-hidden="true" />
      </Button>
      {open && (
        <Menu popover={popover} label={t("More actions")}>
          {entries.map((entry) => (
            <MenuItem key={entry.id} data-action={entry.id} onSelect={() => entry.onSelect(popover.anchor.current!)}>{entry.label}</MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
}

function FeatureRow({ space, feature, onOpen }: { space: Space; feature: Feature; onOpen: () => void }) {
  const t = useT();
  const { label, Icon, useSummary } = feature.spaceFeature;
  const summary = useSummary(space.id);
  return (
    <li className="space-page-row" data-feature={feature.id}>
      <Pressable type="button" className="space-page-open" onClick={onOpen}>
        <Icon size={20} aria-hidden="true" />
        <span className="space-page-name phone-list-text">{t(label)}</span>
        {summary && <span className="space-page-summary phone-small-label">{summary}</span>}
        <ChevronRight size={20} aria-hidden="true" className="space-page-chevron" />
      </Pressable>
    </li>
  );
}

function AddRow({ space, feature, online }: { space: Space; feature: Feature; online: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const name = t(feature.spaceFeature.label);
  return (
    <li className="space-page-row" data-feature={feature.id}>
      <Button type="button" variant="ghost" disabled={!online || busy} aria-label={t("List {name} here", { name })}
        onClick={() => { setBusy(true); void setListed(space.id, feature.id, true).finally(() => setBusy(false)); }}>
        <Plus size={16} aria-hidden="true" /> {name}
      </Button>
    </li>
  );
}
