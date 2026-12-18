import { devicesListHere, joinScreenHere } from "../lib/data";
import { hostCan } from "../lib/hostCapabilities";
import { lazyWithReload } from "../lib/lazyWithReload";

// SettingsModal probes these routes for the owner. Both entry points use the
// same availability and lazy screens, including the local node's hub list.
export const joinRow = {
  show: joinScreenHere,
  component: lazyWithReload(() => import("./JoinDevicesSetting").then(m => ({ default: m.JoinDevicesSetting }))),
};
export const devicesRow = {
  inline: lazyWithReload(() => import("./MyDevicesSetting").then(m => ({ default: m.MemberDevices }))),
  show: () => devicesListHere() || hostCan("deviceSync"),
  component: lazyWithReload(() => import("./MyDevicesSetting").then(m => ({ default: m.MyDevicesSetting }))),
};
