import { ToolbarLayoutEditor } from "../components/ToolbarLayoutEditor";
import "../components/NavLayoutEditor.css";

// Settings › Writing › 編輯器工具列: which buttons the editor's toolbars show, and in what
// order (components/ToolbarLayoutEditor; the rules are lib/toolbarLayout's). Its own step
// since it is long and rarely changed; the toolbars' 「編輯工具列…」 opens it.
export default function ToolbarSetting() {
  return (
    <div className="settings-section nav-settings">
      <ToolbarLayoutEditor />
    </div>
  );
}
