import { reloadPage } from "../lib/api";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { t } from "../lib/i18n";
import { reportRenderError } from "../lib/reportRenderError";
import { chunkFailureNotice, isChunkLoadError, reloadForNewVersion } from "../lib/lazyWithReload";
import "./AppErrorBoundary.css";
import { Button, layerClass } from "./ui";

// Last-resort catch for the whole React tree. Before this existed, any render
// error white-screened the app with nothing but the console to go on. The
// fallback deliberately avoids app state/providers (they may be the thing
// that crashed): plain markup, theme tokens, a hard reload.
//
// Error boundaries must be class components — React has no hook equivalent
// for getDerivedStateFromError/componentDidCatch.

type Props = { children: ReactNode };
type State = { error: Error | null; refusal?: string; reloading?: boolean };

export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportRenderError("AppErrorBoundary", error, info);
  }

  private async reloadPart() {
    if (this.state.reloading) return;
    this.setState({ reloading: true, refusal: undefined });
    const verdict = await reloadForNewVersion({}).catch(() => ({ kind: "unknown" } as const));
    if (verdict.kind !== "safe") this.setState({ reloading: false, refusal: verdict.kind === "offline"
      ? t("No network right now. Reload once you're back online.")
      : t("Couldn't confirm your text is saved, so the page can't reload. Try again in a moment.") });
  }

  render() {
    if (!this.state.error) return this.props.children;
    const chunk = isChunkLoadError(this.state.error);
    const { title, body } = chunk ? chunkFailureNotice() : {
      title: t("Something went wrong"),
      body: t("The app hit an unexpected error. Your notes are safe — changes are persisted as you work. Reloading usually fixes it."),
    };
    return (
      <div className={`${layerClass.fill} app-error-boundary`} role="alert">
        <h1>{title}</h1>
        <p>{body}</p>
        {this.state.refusal && <p role="status">{this.state.refusal}</p>}
        <Button type="button" disabled={this.state.reloading} onClick={() => chunk ? void this.reloadPart() : reloadPage()}>
          {t("Reload")}
        </Button>
      </div>
    );
  }
}
