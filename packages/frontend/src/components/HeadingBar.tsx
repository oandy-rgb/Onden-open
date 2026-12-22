import "./HeadingBar.css";

/** One decorative level marker, whether the heading is a note button or a public link. */
export function HeadingBar({ level }: { level: 1 | 2 | 3 }) {
  return <span className="note-edge-bar" data-level={level} aria-hidden="true" />;
}
