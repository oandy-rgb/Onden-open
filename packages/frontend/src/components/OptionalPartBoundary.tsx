import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportRenderError } from "../lib/reportRenderError";
import { MissingPartContext, chunkFailureNotice, isChunkLoadError, onMissingPartsRetry } from "../lib/lazyWithReload";

// A small part of the always-on shell that loads on use (the device notices' wording, the open ⋯ of a note) and that
// the app can do without. When its file is not on this device (offline before lib/offlineWarmup fetched it, or an
// update removed it and lazyWithReload could not reload), the part is left out and the rest stays where it is: the
// note being written, the workspace. Without this the failure climbs to RegionErrorBoundary, which passes code-split
// failures on, and AppErrorBoundary replaces the whole app with its error screen.
//
// Only a file that did not load is answered here. Any other render error goes on to the region / app boundary as
// before: a bug in the part is not "missing". A lazily loaded component keeps the failure, so a later mount fails the same way and
// is left out again; reloading (the sentence missingPartMessage gives) is what fetches the file.

type Props = {
  children: ReactNode;
  /** Which part this is, for the console report only (never shown). */
  part: string;
  /** Called once the part is known to be missing, e.g. to close the menu that asked for it and say why. */
  onMissing?: () => void;
  /** Drawn in place of the missing part, for a part whose absence the person must hear about. Default: nothing. */
  fallback?: ReactNode;
};
type State = { missing: boolean; error: Error | null };

export default class OptionalPartBoundary extends Component<Props, State> {
  state: State = { missing: false, error: null };
  private stop?: () => void;

  componentDidMount() { this.stop = onMissingPartsRetry(() => this.setState({ missing: false })); }

  componentWillUnmount() { this.stop?.(); }

  static getDerivedStateFromError(error: Error): State {
    return isChunkLoadError(error) ? { missing: true, error: null } : { missing: false, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (!isChunkLoadError(error)) return; // reported by the boundary it goes on to
    reportRenderError(`OptionalPartBoundary:${this.props.part}`, error, info);
    this.props.onMissing?.();
  }

  render() {
    if (this.state.error) throw this.state.error;
    if (this.state.missing) return this.props.fallback ?? null;
    // No stand-in underneath: the failure comes up to this boundary, which answers it.
    return <MissingPartContext.Provider value={null}>{this.props.children}</MissingPartContext.Provider>;
  }
}

export function missingPartMessage(): string {
  return chunkFailureNotice().body;
}
