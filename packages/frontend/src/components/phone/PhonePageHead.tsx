import { ChevronLeft, MoreHorizontal, Search, type LucideIcon } from "lucide-react";
import { Fragment, isValidElement, useLayoutEffect, useRef, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useT } from "../../lib/i18n";
import { openSearch } from "../../lib/searchRequest";
import { classNames } from "../../lib/utils";
import { Button, Menu, MenuItem, MenuLabel, Tab, TabList, TOP_BAR_ATTR, usePopover } from "../ui";
import "./PhonePageHead.css";
import "./phonePage.css";

// The one row at the top of a phone page (≤900px). A page puts it first in its own content; on a
// computer it draws nothing.
//
//   <PhonePageHead title={t("Review")} note={t("{n} left", { n })} actions={[…]} menu={[…]} />
//   <PhonePageHead tabs={[{ id, label, current, onSelect }]} label={t("Reading")} primary={…} />
//
// Left: the tabs (the chosen one is always in view), the page's name (once on a screen), or a way back and the
// page's own tab row (`row`: a tag page's views), whose ⋯ the page puts in the slot (`slotRef`). Right: at most two icons and one filled
// button. Search is always the first icon and the head adds it itself; the second is the page's one
// action, or ⋯ when there is more than one thing to hold (the other actions, then `menu`).
// Its height, with the top safe area, is --ac-topbar-height (styles/chrome-heights.css): a page
// never writes the number.

export type PhoneHeadAction = {
  id: string;
  /** The button's accessible name (i18n'd by the page). */
  label: string;
  Icon: LucideIcon;
  /** Gets the pressed button (⋯ when folded), for a menu that opens beside it. */
  onSelect: (button: HTMLElement) => void;
  /** A small dot: the page is narrowed or has something to see. */
  marked?: boolean;
};

export type PhoneHeadMenuEntry = {
  id: string;
  label: string;
  onSelect: (button: HTMLElement) => void;
  /** Present for a choice: ticked or not. */
  checked?: boolean;
  /** A small heading drawn above this entry (the first of a group). */
  heading?: string;
};

export type PhoneHeadTab = {
  id: string;
  label: string;
  /** Drawn after the label (a count, a dot). */
  mark?: ReactNode;
  current: boolean;
  onSelect: () => void;
  /** A class the tab also carries. */
  className?: string;
  /** The tab's DOM id and the panel it shows, where the page has one. */
  domId?: string;
  controls?: string;
};

type Common = {
  actions?: readonly PhoneHeadAction[];
  menu?: readonly PhoneHeadMenuEntry[];
  /** The page's one filled button; an element when the button keeps a state of its own (the website's 「發布」). */
  primary?: PhoneHeadAction | ReactElement;
};

type PhoneHeadBack = { label: string; onBack: () => void };

type Props = Common & (
  | { title: string; /** A quiet word beside the name (「剩 14 張」), or one small control. */ note?: ReactNode; /** A page inside the page: the way out, left of the name. */ back?: PhoneHeadBack; tabs?: never; label?: never; row?: never; slotRef?: never }
  | { tabs: readonly PhoneHeadTab[]; /** The tab row's accessible name. */ label: string; title?: never; note?: never; row?: never; back?: never; slotRef?: never }
  | { row: ReactNode; back: PhoneHeadBack; /** Where the page draws what follows search. */ slotRef?: (el: HTMLElement | null) => void; title?: never; note?: never; tabs?: never; label?: never }
);

export default function PhonePageHead(props: Props) {
  const phone = useIsMobile();
  return phone ? <Head {...props} /> : null;
}

/** A page whose head is only its name: `withPhoneHead("Map", MapPage)`. */
export function withPhoneHead<P extends object>(title: string, Page: ComponentType<P>) {
  return function Headed(props: P) {
    const t = useT();
    return (
      <>
        <PhonePageHead title={t(title)} />
        <Page {...props} />
      </>
    );
  };
}

function Head({ actions = [], menu = [], primary, ...left }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const popover = usePopover<HTMLButtonElement>({ open, onClose: () => setOpen(false), placement: "bottom-end" });
  // One icon slot is search's; a lone action takes the other, anything more goes behind ⋯.
  const lone = menu.length === 0 && actions.length === 1 ? actions[0] : null;
  const folded: readonly (PhoneHeadAction | PhoneHeadMenuEntry)[] = lone ? [] : [...actions, ...menu];
  const marked = !lone && actions.some((a) => a.marked);
  const header = useRef<HTMLElement>(null);
  // A row that overflows scrolls to the chosen tab, when it appears and when the choice changes. Only the row
  // moves (scrollIntoView would also move whatever holds the page).
  const currentTab = left.tabs?.find((tab) => tab.current)?.id;
  useLayoutEffect(() => {
    const tab = header.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const row = tab?.parentElement;
    if (!tab || !row) return;
    const shown = row.getBoundingClientRect();
    const at = tab.getBoundingClientRect();
    // The row fades out at its right edge; its scroll-padding says how far (PhonePageHead.css).
    const end = shown.right - (parseFloat(getComputedStyle(row).scrollPaddingRight) || 0);
    if (at.left < shown.left) row.scrollLeft += at.left - shown.left;
    else if (at.right > end) row.scrollLeft += at.right - end;
  }, [currentTab]);
  return (
    <header ref={header} className="phone-page-head" {...{ [TOP_BAR_ATTR]: "" }}>
      {left.back && (
        <Button type="button" variant="icon" size="sm" className="phone-page-head__back" onClick={left.back.onBack}
          title={left.back.label} aria-label={left.back.label}>
          <ChevronLeft size={20} aria-hidden="true" />
        </Button>
      )}
      {left.row !== undefined ? (
        <div className="phone-page-head__row">{left.row}</div>
      ) : left.tabs ? (
        <TabList className="phone-page-head__tabs" label={left.label}>
          {left.tabs.map((tab) => (
            <Tab key={tab.id} id={tab.domId} controls={tab.controls} selected={tab.current} tapTarget={false} onClick={tab.onSelect}
              className={classNames("phone-page-head__tab", tab.current && "active", tab.className)}>
              <span className="phone-page-head__label">{tab.label}{tab.mark}</span>
            </Tab>
          ))}
        </TabList>
      ) : (
        <div className="phone-page-head__name">
          <h1 className="phone-page-head__title phone-page-title">{left.title}</h1>
          {left.note && <span className="phone-page-head__note">{left.note}</span>}
        </div>
      )}
      <div className="phone-page-head__tools">
        <Button type="button" variant="icon" size="sm" className="phone-page-head__search" onClick={openSearch}
          title={t("Search")} aria-label={t("Search")}>
          <Search size={20} aria-hidden="true" />
        </Button>
        {left.slotRef && <div className="phone-page-head__slot" ref={left.slotRef} />}
        {lone && <HeadAction action={lone} />}
        {folded.length > 0 && (
          <Button ref={popover.anchor} type="button" variant="icon" size="sm" className="phone-page-head__more"
            aria-label={t("More actions")} title={t("More actions")} aria-haspopup="menu" aria-expanded={open}
            onClick={() => setOpen((v) => !v)}>
            <MoreHorizontal size={20} aria-hidden="true" />
            {marked && <span className="phone-page-head__dot" aria-hidden="true" />}
          </Button>
        )}
        {isValidElement(primary) ? <span className="phone-page-head__primary">{primary}</span> : primary && (
          <Button type="button" variant="primary" size="sm" className="phone-page-head__primary" data-action={primary.id}
            onClick={(event) => primary.onSelect(event.currentTarget)} aria-label={primary.label} title={primary.label}>
            <primary.Icon size={20} aria-hidden="true" />
          </Button>
        )}
        {open && folded.length > 0 && (
          <Menu popover={popover} label={t("More actions")}>
            {folded.map((entry) => (
              <Fragment key={entry.id}>
                {"heading" in entry && entry.heading && <MenuLabel>{entry.heading}</MenuLabel>}
                <MenuItem data-action={entry.id} checked={"checked" in entry ? entry.checked : undefined}
                  onSelect={() => entry.onSelect(popover.anchor.current!)}>
                  {entry.label}
                </MenuItem>
              </Fragment>
            ))}
          </Menu>
        )}
      </div>
    </header>
  );
}

function HeadAction({ action: { id, label, Icon, onSelect, marked } }: { action: PhoneHeadAction }) {
  return (
    <Button type="button" variant="icon" size="sm" className="phone-page-head__action" data-action={id}
      onClick={(event) => onSelect(event.currentTarget)} title={label} aria-label={label}>
      <Icon size={20} aria-hidden="true" />
      {marked && <span className="phone-page-head__dot" aria-hidden="true" />}
    </Button>
  );
}
