// The wording of what a page shows after leaving a live-editing room with typing the room never stored (draftRoomHold.ts).
// That part is taken up at boot without the live-editing module (writeQueue takeInLeftWrites), so it registers its own wording
// and does not rely on modules/collab/i18n.zh-TW.ts being loaded.

export const ROOM_LEFT_ZH_TW: Record<string, string> = {
  "The shared note changed while you were away, so your version was not written over it.": "你離線時這則共同筆記有別的改動，所以沒有用你的版本蓋過去。",
  "Some of what you typed could not be matched with the shared note. Nothing was overwritten: your version is kept here for you to copy.": "你打的部分內容對不上共同筆記。沒有蓋掉任何東西：你的版本留在這裡，可以複製出來。",
  "Some of what you typed could not be saved into the note. Nothing was overwritten: your version is kept here for you to copy.": "你打的部分內容沒辦法存進筆記。沒有蓋掉任何東西：你的版本留在這裡，可以複製出來。",
};
