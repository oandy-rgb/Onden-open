// The diary on a space's page: the newest day's date, and that space's days.
import { NotebookPen } from "lucide-react";
import type { SpaceFeature } from "../types";
import { useLatestDiary } from "./spaceDiaries";
import SpaceJournal from "./SpaceJournal";

const feature: SpaceFeature = { order: 2, label: "Journal", Icon: NotebookPen, useSummary: useLatestDiary, Page: SpaceJournal };
export default feature;
