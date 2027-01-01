import { joinScreenHere } from "../lib/data";
import { inDesktopShell } from "../lib/desktopBridge";
import { hostKind } from "../lib/hostCapabilities";
import { lazyWithReload } from "../lib/lazyWithReload";

// Both entry points use the same availability and lazy screens. SettingsModal probes the join screen's route for the owner; the list of devices is on
// every page with a server (the browser-only trial has none; the desktop app where its join screen is), and draws nothing where there is nothing to list.
export const joinRow = {
  show: joinScreenHere,
  component: lazyWithReload(() => import("./JoinDevicesSetting").then(m => ({ default: m.JoinDevicesSetting })), { floats: false }),
};
export const devicesRow = {
  inline: lazyWithReload(() => import("./MyDevicesSetting").then(m => ({ default: m.MemberDevices })), { floats: false }),
  // the desktop app has a server only once it joined one, which its join screen is for
  show: () => hostKind() === "localNode" || (inDesktopShell() ? joinScreenHere() : hostKind() === "server"),
  component: lazyWithReload(() => import("./MyDevicesSetting").then(m => ({ default: m.MyDevicesSetting })), { floats: false }),
};
