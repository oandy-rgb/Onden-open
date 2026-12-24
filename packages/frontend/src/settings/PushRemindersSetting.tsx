import type { SettingContext } from "../lib/settingsTypes";
import PushRemindersRow from "./PushRemindersRow";

// Settings › Language and time: the reminder kinds this device can get. Today that is task reminders
// on the lock screen; a server without push has none, and nothing is drawn.
export default function PushRemindersSetting({ ctx }: { ctx: SettingContext }) {
  return <PushRemindersRow online={ctx.online} />;
}
