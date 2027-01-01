// The one board writer of the app: lib/data's canvasWriter over the live store. It loads with the board's code, not at
// boot (lib/data boardWriterDoor.ts, which is what `canvasWriter` is). A screen that moves cards imports this file for
// that effect and keeps calling `canvasWriter`.
import { tagBoardMemberIds } from "./boardLayout";
import { boardContext, connectBoardWriter, makeCanvasWriter } from "./data";

export const boardWriter = makeCanvasWriter(boardContext(tagBoardMemberIds));
connectBoardWriter(boardWriter);
