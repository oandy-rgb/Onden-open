// The look of a view tab (text with the accent line under the open one), for a tab row that is not a note's or a tag's views.
import { classNames } from "../../lib/utils";
import "./ViewTabs.css";

export const VIEW_TAB_LIST = "view-tabs-list";
export const viewTabClass = (active: boolean) => classNames("view-tab", active && "view-tab--active");
