import { useT, tn } from "../../lib/i18n";
import { isOnlyMe, type Space } from "../../lib/spaces";
import { inSpace, spaceCountOf, type Roster, type RosterPerson } from "./roster";

const NAMES_SHOWN = 3;

/** The one plain sentence above the columns: who sees the space that is
 *  selected, or how many spaces the person that is selected is in. */
export function useSelectionSentence() {
  const t = useT();
  const names = (list: RosterPerson[]) => list.length <= NAMES_SHOWN + 1
    ? list.map((p) => p.name).join(t(", "))
    : t("{names} and {n} more", { names: list.slice(0, NAMES_SHOWN).map((p) => p.name).join(t(", ")), n: list.length - NAMES_SHOWN });
  return {
    space(roster: Roster, space: Space): string {
      // A published space's notes are read on the website, so nothing here says only you see them.
      const published = space.capabilities.publish === true;
      const onTheWebsite = t("Only you are in this space, but its notes go on your public website.");
      if (space.kind === "personal") {
        if (!isOnlyMe(space)) return t("Other people can see the notes here too.");
        return published ? onTheWebsite : t("Only you can see this. People you invite can't either.");
      }
      const others = inSpace(roster, space).filter((p) => p.id !== roster.meId);
      if (others.length === 0) return published ? onTheWebsite : t("Only you for now. Once you add someone, they can see these notes.");
      return t("You and {names} can see the notes here.", { names: names(others) });
    },
    person(roster: Roster, person: RosterPerson, spaces: readonly Space[]): string {
      const n = spaceCountOf(roster, person, spaces);
      return n === 0 ? t("{name}: not in any space", { name: person.name })
        : tn("{name}: in 1 space", "{name}: in {n} spaces", n, { name: person.name });
    },
  };
}

/** A space's one line under its name in the list. */
export function useAudienceText() {
  const t = useT();
  return (roster: Roster, space: Space): string => {
    const onlyYou = () => (space.capabilities.publish === true ? t("You and your website") : t("Only you"));
    if (space.kind === "personal") return isOnlyMe(space) ? onlyYou() : t("You and others");
    const others = inSpace(roster, space).filter((p) => p.id !== roster.meId);
    const mine = inSpace(roster, space).some((p) => p.id === roster.meId);
    if (others.length === 0) return mine ? onlyYou() : t("Nobody yet");
    return !mine ? t("{n} people", { n: others.length })
      : tn("You and 1 other", "You and {n} others", others.length);
  };
}
