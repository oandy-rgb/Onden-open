import { useT } from "../lib/i18n";
import { displayTitle } from "../lib/noteLabel";
import { useCardAudienceReview } from "../lib/cardAudienceGate";
import MoveToSpaceConfirm from "./MoveToSpaceConfirm";

// The reminder when notes that some of the board's people cannot see are put on it
// (lib/boardCardAudience). It is the sidebar's move-to-another-space confirmation, with a third
// choice, 「照樣放」, and a title that says what is going on. A note of 「只有我」 on a board in another
// space goes on only once moved (`mustMove`): 「照樣放」 is offered only when some other note can take it,
// and leaves those notes off. Mounted once (BuilderWorkspace).
export default function BoardCardAudienceConfirm() {
  const t = useT();
  const review = useCardAudienceReview();
  if (!review) return null;
  const { hidden, to, preview, answer } = review;
  const [first, ...rest] = hidden.map((h) => h.node);
  const someoneGains = preview.gain.some((m) => m.type !== "agent");
  const mustMove = hidden.some((h) => h.mustMove);
  const canKeep = hidden.some((h) => !h.mustMove);
  // The name of the space such a note is in: its owner may have renamed it.
  const own = hidden.find((h) => h.mustMove)?.from;
  const title = !someoneGains
    ? (hidden.length === 1
      ? t("“{title}” is in “{space}”: move it to this board's space to put it on the board", { title: displayTitle(first!.title), space: own! })
      : t("{n} of these notes are in “{space}”: move them to this board's space to put them on the board", { n: hidden.length, space: own! }))
    : hidden.length === 1
      ? t("This card is in “{space}”; the other people on the board can't see it", { space: hidden[0]!.from })
      : t("{n} of these cards can't be seen by the board's other people", { n: hidden.length });
  return (
    <MoveToSpaceConfirm
      node={first!} alsoMove={rest} to={to} parentTitle={null} knownPreview={preview}
      title={title} wrapTitle backLabel={t("Cancel")} moveLabel={t("Move to this space")}
      detail={<>
        {hidden.length > 1
          ? <ul className="move-to-hint-line">{hidden.map(({ node, from }) => <li key={node.id}>{t("“{title}” — in {space}", { title: displayTitle(node.title), space: from })}</li>)}</ul>
          : someoneGains && <p className="move-to-hint-line">{t("Once placed, only the people who can see “{title}” will see its card.", { title: displayTitle(first!.title) })}</p>}
        {mustMove && someoneGains && <p className="move-to-hint-line">{t("A note in “{space}” goes on a board in another space only once it is moved there.", { space: own! })}</p>}
      </>}
      secondaryAction={canKeep ? { label: t("Place anyway"), onClick: () => answer("keep") } : undefined}
      onBack={() => answer("cancel")} onClose={() => answer("cancel")} onMoved={(moved) => answer("move", moved)}
    />
  );
}
