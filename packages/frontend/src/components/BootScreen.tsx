import BootWatchdog from "./BootWatchdog";
import { layerClass } from "./ui";

/** The logo and spinner the app shows while it is not ready to be used. */
function BootSplash({ className = "" }: { className?: string }) {
  return (
    <div className={`app-boot-screen ${className}`.trim()}>
      <div className="app-boot-logo">Onden</div>
      <div className="app-boot-spinner" />
    </div>
  );
}

/** Shown until the workspace has its data (BuilderWorkspace), and
 *  while its code downloads after sign-in (BuilderApp). */
export default function BootScreen({ failed = false }: { failed?: boolean }) {
  return (
    <BootWatchdog failed={failed}>
      <main className="app-shell">
        <BootSplash />
      </main>
    </BootWatchdog>
  );
}

/** The same splash over a workspace that is mounted but not yet where the launch puts it (BuilderWorkspace,
 *  hooks/useLandingNote `landed`): the screen goes from the splash straight to the landing note, never through a
 *  notes list that the note then covers. */
export function BootCover() {
  return <BootSplash className={`${layerClass.fill} app-boot-cover`} />;
}
