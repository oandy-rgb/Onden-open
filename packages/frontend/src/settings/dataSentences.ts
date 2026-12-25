// What the rows of Settings › Data and backup say inside their steps (English; translated where shown). Kept here so
// the step and settings search (SettingDef `says`) read the same words.

export const FULL_BACKUP = {
  holds: "Notes, attachments, drawings and tag settings in one zip. Restore it into Onden, or open it as a folder.",
  leavesOut: "Leaves out other members' private notes, accounts and keys.",
  leavesOutAndHistory: "Leaves out version history, other members' private notes, accounts and keys.",
};
export const RESTORE_BACKUP = {
  previews: "Shows what it will do before anything changes; nothing already there is overwritten.",
};
export const DEVICE_FILE = {
  saves: "Saves all your notes in one file that you open on a new device of yours. The two devices will not update each other afterwards.",
  noPictures: "Pictures and files added to notes are not in the file yet.",
};
export const BRING_NOTES = {
  takes: "Takes the file you made on your other device into this one, which must have no notes of its own. The two devices will not update each other afterwards.",
};
export const JOIN = {
  computerJoins: "Makes this computer one of your devices: it takes a copy of all the notes of your server.",
  deviceJoins: "Makes this device one of your devices: it takes a copy of all the notes of your server.",
  computerEmpty: "This computer must have no notes of its own: after joining, what is on it is your server's notes. Attachments are copied after the notes.",
  deviceEmpty: "This device must have no notes of its own here: after joining, what is on it is your server's notes. Attachments are copied after the notes.",
};
export const MARKDOWN_EXPORT = { for: "For Obsidian, Logseq or any text editor." };
export const TAG_PACKS = { from: "Tag packs other people shared" };
export const STORAGE = {
  serverCopy: "This device keeps a copy for working offline. Clearing site data removes only that copy; your notes stay on the server.",
  folderCopy: "A local database copy is saved to this folder. Keep a separate backup before clearing browser data.",
  browserOnly: "Data is stored in {place}. Clearing its stored data erases it. Download a backup or choose a folder for a local copy.",
};
export const DEVICE_DOWNLOAD = {
  holds: "The notes and waiting changes this device keeps, as one file you can restore here.",
  leavesOut: "Cached notes and waiting changes only; no media or server history.",
  leavesOutNoServer: "Cached notes and waiting changes only; no media.",
};
/** The same row where the page holds its own backend: the copy is only what the page draws from. */
export const PAGE_COPY_DOWNLOAD = {
  holds: "The copy this page keeps for drawing your notes. This version can't restore from it; use Full backup to get your notes back later.",
  leavesOut: "Cached notes only; no pictures or files.",
};
export const DEVICE_RESTORE = {
  replaces: "Replaces this device's copy and its waiting changes. The server is not rolled back.",
};
