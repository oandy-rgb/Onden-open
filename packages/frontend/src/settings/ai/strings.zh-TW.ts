// 設定 › AI 的繁中字串。整頁不出現任何廠商或模型品牌名稱（test/guards/aiSettingsPage.guard.test.ts 檢查這個檔與這一頁的原始碼）。
// 白話：連線 = 一個 AI 用來運作的東西：一把 API 金鑰，或一組連線碼；AI = 用某條連線的那個角色。
// 金鑰只指 API 金鑰；那組只顯示一次的祕密一律叫「連線碼」（別家軟體可能叫它金鑰或權杖，只在說明那一步時提到）。

export const AI_SETTINGS_ZH_TW: Record<string, string> = {
  // 頁面與區塊
  "Only the owner can set up AI.": "只有擁有者可以設定 AI。",
  "Connect to manage AI.": "連上網路後才能管理 AI。",
  "Could not load the AI settings.": "讀不到 AI 設定。",
  "No AI yet.": "還沒有 AI。",
  "Set up AI": "設定 AI",
  "An AI can read the notes you let it, and suggest changes that wait for your yes. Choose how it connects. You can add more later.": "AI 只讀你讓它讀的筆記，提出的修改要等你同意才會生效。先選它怎麼連進來，之後可以再加。",
  "Kind of connection": "連線的種類",
  "With an API key": "用 API 金鑰",
  "Write the address and the key, test it, and save.": "填位址和金鑰，測試通過就能儲存。",
  "Let your own AI connect in": "讓你自己的 AI 連進來",
  "You get a connection code and the steps to put it into your own AI app.": "你會拿到一組連線碼，和放進你自己 AI 軟體的步驟。",
  "You get a connection code to put into your own AI app.": "你會拿到一組連線碼，放進你自己的 AI 軟體。",
  "Onden asks your AI service itself. The AI can only suggest changes; you accept each one.": "由 Onden 自己去問你的 AI 服務。AI 只能提建議，每一筆都要你接受。",

  // 卡片
  "No AI is using it yet.": "還沒有 AI 在用。",
  "Used by {names}": "給 {names} 用",
  "Test": "測試",
  "Testing…": "測試中…",
  "It works. 1 model is available.": "可以用，有 1 個模型。",
  "It works. {n} models are available.": "可以用，有 {n} 個模型。",
  "The test did not work. Check the address and the key.": "測試沒有通過。請檢查位址和金鑰。",
  "Delete the key “{name}”": "刪除金鑰「{name}」",
  "Delete the key “{name}”? AIs that run on it stop until you give them another connection.": "刪除金鑰「{name}」？用它的 AI 會停用，直到你給它們別的連線。",
  "Model: {model}": "模型：{model}",
  "Change connection": "換連線",
  "The key it used was deleted.": "它用的金鑰已刪除。",
  "It has no connection yet.": "它還沒有連線。",
  "Give it “Can edit” in a space that lets AI read, so it can suggest changes there.": "在一個開啟「AI 可以讀」的空間給它「可編輯」，它才能在那裡提建議。",
  "It isn't in any space yet, so it can't read any notes. Add it to a space and choose what it may do there.": "它還不在任何空間，所以讀不到任何筆記。把它加進空間，並選它在那裡能做什麼。",
  "Add {name} to a space": "把 {name} 加進空間",
  "Stopped": "停用中",

  // 連線碼的步驟（「怎麼接」與剛建好的那一屏共用）
  "Connection code of {name}": "{name} 的連線碼",
  "Shown only this once. Copy it now.": "只會顯示這一次，請現在複製。",
  "Copy the connection code.": "複製連線碼。",
  "Copy connection code": "複製連線碼",
  "In your AI software, add a new MCP server with this address:": "在你的 AI 軟體裡新增一個 MCP 伺服器，位址填這個：",
  "Copy address": "複製位址",
  "When it asks for a key or token, paste the connection code.": "它要金鑰或權杖時，貼上連線碼。",
  "Leave without copying": "不複製就離開",
  "Code without a name": "沒有名稱的連線碼",
  "Remove {name}? Its connection codes stop working and it leaves every space.": "移除 {name}？它的連線碼會失效，也會離開所有空間。",

  // 卡片上的狀態（膠囊內不加句號）
  "Paused": "已暫停",

  // 新增連線
  "Name for this key (optional)": "這把金鑰的名稱（可留空）",
  "Taken from the address when left blank": "留空就用位址當名稱",
  "Hide price fields": "收起價格欄位",
  "Add prices (optional)": "填價格（選填）",
  "Name for this connection code (optional)": "這組連線碼的名稱（可留空）",
  "Who uses it?": "給誰用？",
  "An AI you already have": "現有的某個 AI",
  "A new AI": "新增一個 AI",
  "Nobody yet. Only keep the key.": "先不給誰用，只存起來。",
  "An AI called “AI” is made for it. In notes you call it with @ai.": "會自動建立一個叫「AI」的 AI 給它用，在筆記裡用 @ai 呼叫它。",
  "It will be used by {name}.": "會給 {name} 用。",
  "You have no AI yet. Make a new one.": "你還沒有 AI，請新增一個。",
  "Which AI": "哪個 AI",
  "What should this AI be called?": "這個 AI 要叫什麼？",
  "The key will be saved as “{name}”.": "這把金鑰會存成「{name}」。",
  "The connection was saved.": "連線已儲存。",
  "The connection code was made.": "連線碼已產生。",
  "The key was saved, but {name} could not be switched to it. Try again, or choose it from “Change connection”.": "金鑰已儲存，但 {name} 沒能換成它。請再試一次，或從「換連線」選它。",

  // 新增 AI
  "{name} was added.": "已新增 {name}。",
  "What does it run on?": "它用什麼連線？",
  "A saved API key": "已存的 API 金鑰",
  "Your own AI, with a connection code": "你自己的 AI，用連線碼",

  // 換連線
  "Change connection of {name}": "換 {name} 的連線",
  "Run {name} on…": "讓 {name} 改用…",
  "Another saved API key": "另一把已存的金鑰",
  "{name} now runs on the new connection.": "{name} 已改用新的連線。",

  // 編輯 AI
  "Name of {name}": "{name} 的名稱",
  "Save name": "儲存名稱",
  "Connection of {name}": "{name} 的連線",
  "There are no shared spaces yet.": "還沒有共用空間。",
  "Remove this AI": "刪除這個 AI",

  // 空間權限（「設定 › AI」與「空間與成員」共用）
  "This space doesn't let AI read.": "這個空間沒有開啟「AI 可以讀」。",
  "This space doesn't let AI read, so “{standing}” has no effect now. Letting AI read here brings it back.": "這個空間沒有開啟「AI 可以讀」，所以「{standing}」現在沒有作用。打開「AI 可以讀」就會恢復。",
  "The key was saved, but it could not be found again. Close this and look in the list.": "金鑰已儲存，但找不到它。請關閉後到清單裡看。",
  "Let AI read here": "打開「AI 可以讀」",
  "Let AI read the notes in “{space}”? Every AI that stands in this space will be able to read them.": "要開啟「{space}」的「AI 可以讀」嗎？所有在這個空間裡的 AI 都會讀得到。",

  // 舊入口的提示（空間與成員）

  // 用這台電腦上的 AI 回答（桌面版）
  "Answer with the AI on this computer": "用這台電腦上的 AI 回答",
  "Lets an AI tool that is already signed in on this computer answer questions in your notes. It uses your own AI subscription, so no API key is needed. It answers only while this app is open.": "讓這台電腦上已經登入的 AI 工具回答你筆記裡的問題。用的是你自己的 AI 訂閱，不需要 API 金鑰。只有這個 App 開著的時候才會回答。",
  "No AI tool was found on this computer. Install one and sign in to it, then come back and turn this on.": "這台電腦上找不到 AI 工具。請先安裝並登入它，再回來打開。",
  "The AI tool on this computer is not signed in. Sign in to it in a terminal, then come back and turn this on.": "這台電腦上的 AI 工具還沒登入。請在終端機登入它，再回來打開。",
  "This computer cannot keep the connection code safely (no system key store is available), so this stays off.": "這台電腦無法安全儲存連線碼（沒有系統的金鑰儲存），所以不能打開。",
  "That address cannot be used. It must start with https:// (http:// only works for this computer or your home network).": "這個網址不能用。要以 https:// 開頭（http:// 只有這台電腦或家裡的內網可以用）。",
  "Could not reach that server. Check the address and your connection.": "連不上那台伺服器。請檢查網址和網路。",
  "The app is still starting. Try again in a moment.": "App 還在啟動，請稍後再試。",
  "Starting…": "啟動中…",
  "That connection code looks incomplete. Copy the whole code and try again.": "這組連線碼看起來不完整。請整組複製後再試一次。",
  "Answering with the AI on this computer is not available in this app right now.": "這個 App 目前不能用這台電腦上的 AI 回答。",
  "The AI was made, but its connection code could not be shown. Press the button again to give it a new one.": "AI 已建立，但連線碼沒能顯示。再按一次，會替它做一組新的。",
  "Something went wrong. Try again.": "出了點問題，請再試一次。",
  "On. Questions are answered as they come in.": "開著。有問題進來就會回答。",
  "Answering a question now.": "正在回答一個問題。",
  "Cannot reach the server. It will keep trying.": "連不上伺服器，會自動再試。",
  "This computer": "這台電腦",
  "AI on this computer": "這台電腦上的 AI",
  "Turned on. This computer now answers for that server while the app is open.": "已打開。App 開著的時候，這台電腦會替那台伺服器回答。",
  "Another Onden server": "另一台 Onden 伺服器",
  "Turning on…": "打開中…",
  "Answering for {address}": "正在替 {address} 回答",
  "This computer only answers; your notes stay on that server. On that server, make an AI with its own connection code, then paste the server's address and the code here.": "這台電腦只負責回答，你的筆記留在那台伺服器。請在那台伺服器建立一個有連線碼的 AI，再把伺服器的網址和連線碼貼到這裡。",
  "Connection code": "連線碼",
  "This computer will answer for: {address}. Is that right?": "這台電腦會替這個網址回答：{address}。對嗎？",
  "Change the address": "改網址",
  "Save and turn on": "儲存並打開",
  "Check the address": "確認網址",

  // 誰在回答（一行，只是資訊）
  "Watched: it can only use Onden's tools ({where})": "已看管：只能用 Onden 的工具（{where}）",
  "Watched: it can only use Onden's tools": "已看管：只能用 Onden 的工具",
  "{host}, {tool}": "{host}、{tool}",
  "External AI: Onden can't control what else it can do, and questions and the notes they involve are sent to {name}": "外部 AI：Onden 管不到它的其他能力，問題與相關筆記會送到 {name}",
  "that service": "那個服務",
  "Name of the outside AI service": "外部 AI 服務的名稱",
  "Shown in the line about who answers. Leave it empty to use the name it reports.": "顯示在「誰在回答」那一行。留空就用它自己回報的名稱。",
  "Save service name": "儲存服務名稱",

  // 一個 AI 一張卡：能在哪裡問它，一個地方一行
  "Asking in {name}’s own app: {state}": "在 {name} 的 App 裡問：{state}",
  "Asking inside Onden: {state}": "在 Onden 裡問：{state}",
  "yes": "可以",
  "yes, last connected {when}": "可以，上次連上 {when}",
  "yes, not used yet": "可以，還沒用過",
  "yes, with the key “{name}”": "可以，用金鑰「{name}」",
  "paused": "已暫停",
  "not yet": "還不行",
  "not yet, it needs a connection code": "還不行，需要一組連線碼",
  "not yet, it needs a new connection code. Last used {when}": "還不行，需要新的連線碼（上次使用 {when}）",
  "not yet, no answering program has connected": "還不行，還沒有接上回答程式",
  "not yet, its answering program is not connected (last connected {when})": "還不行，回答程式沒連上（上次連上是 {when}）",
  "How to let it answer": "怎麼讓它回答",
  "Use an API key instead": "改用 API 金鑰",
  "Answer on this computer": "讓這台電腦回答",
  "Switch": "換成這個",
  "the other AI": "另一個 AI",
  "This computer answers for one AI at a time. Stop answering for {name}?": "這台電腦一次只能替一個 AI 回答。要停止替 {name} 回答嗎？",
  "Notes in this app, as {name}": "這個 App 的筆記，由 {name} 回答",

  // 連線碼的動作
  "Make a connection code": "做一組連線碼",
  "Disconnect": "中斷連線",
  "Disconnect the connection code “{name}”": "中斷連線碼「{name}」",
  "Disconnect the connection code “{name}”? The AI stays, but whatever uses this code loses access until you make another.": "要中斷連線碼「{name}」嗎？AI 還在，但用這組連線碼的程式會立刻失去存取，直到你做一組新的。",
  "Connection codes of {name}": "{name} 的連線碼",
  "Last used {date}": "上次使用 {date}",
  "Never used": "還沒用過",
  "This is enough for your AI software to use your notes. For questions you ask inside Onden, a computer also has to run the answering program: the AI’s page says how.": "這樣你的 AI 軟體就能使用你的筆記。要讓它回答你在 Onden 裡問的問題，還要有一台電腦開著回答程式：作法在這個 AI 的頁面上。",
  "You haven't copied the connection code yet, and it can't be shown again. If you lose it, make a new one on the AI's connection page. Leave anyway?": "你還沒複製連線碼，而且它不會再顯示。弄丟了就在這個 AI 的「連線」裡做一組新的。要直接離開嗎？",
  "The connection code was already made, but its reply was lost, so it can't be shown again. Make a new one on the AI's connection page.": "連線碼已經產生了，但回應遺失，沒辦法再顯示一次。請在這個 AI 的「連線」裡做一組新的。",

  // 回答程式的步驟
  "On a computer that stays on, with an AI tool installed and signed in:": "找一台會一直開著、已經安裝並登入 AI 工具的電腦：",
  "Open the Onden desktop app there, then Settings › AI.": "在那台電腦打開 Onden 桌面版，進「設定 › AI」。",
  "Under “Another Onden server”, enter this address and this AI's connection code (lost it? make a new one).": "在「另一台 Onden 伺服器」填這個網址和這個 AI 的連線碼（弄丟了就做一組新的）。",
  "Keep the app open. It answers while it is running.": "讓 App 開著。開著的時候就會回答。",
  "No desktop app, such as on a server: get Onden's program files (Node.js 20 or newer), save the connection code in a file named ai.key that only you can read, and run:": "沒有桌面版（例如伺服器）：取得 Onden 的程式檔案（需要 Node.js 20 以上），把連線碼存成只有你讀得到的 ai.key 檔，然後執行：",
  "Copy command": "複製指令",
  "The self-hosting guide “Let an AI pick up work on its own machine” has the details.": "詳細步驟見自架指南「讓 AI 在一台機器上自動領工作」。",

  // 金鑰
  "API keys": "API 金鑰",
  "Add an AI": "新增 AI",
  "Add AI": "新增 AI",
  "Add a new API key": "新增一把 API 金鑰",
  "You have no saved key yet. Add a new one below.": "還沒有存好的金鑰。可以在下面新增一把。",
  "New connection": "新增連線",
  "＋ New connection": "＋ 新增連線",

  // 用這台電腦上的 AI 回答：連線碼的說明
  "The AI was made but could not start. Disconnect it on the AI's connection page, then try again.": "AI 已建立，但沒能啟動。請先到那個 AI 的「連線」中斷連線，再重試。",
  "It stopped here, but its connection code could not be disconnected. Disconnect it on the AI's connection page.": "這裡已經停止，但它的連線碼沒能中斷。請到那個 AI 的「連線」中斷連線。",
  "The connection code cannot be shown again. To stop it working altogether, disconnect it on that server.": "連線碼不會再顯示。要讓它完全失效，請到那台伺服器中斷連線。",
  "That server does not accept this connection code. Check that it is complete and has not been disconnected.": "那台伺服器不接受這組連線碼。請確認貼得完整、沒有被中斷。",
  "The server does not accept the connection code (it may have been disconnected). Turn this off and on again.": "伺服器不接受這組連線碼（可能已被中斷）。請關掉再重新打開。",
  "Notes in this app": "這個 App 的筆記",

  // 每個空間的權限
  "Writes directly": "直接寫",
  "Suggests": "建議",
  "Its changes take effect when saved. Each one can be undone": "存了就生效，每次都能復原",
  "Let {name} write directly in “{space}”? Its changes take effect when saved, without waiting for you. Each one can be undone from the history.": "讓 {name} 在「{space}」直接寫？它的修改存了就生效，不等你接受，每次都能從歷史復原。",
  "Let it write directly": "讓它直接寫",

  // 一個 AI 一列、它的頁與連線頁
  "Ready to use": "可以用",
  "It isn't in any space, so it can't read any notes.": "還不在任何空間，讀不到任何筆記。",
  "Can't be asked inside Onden: its answering program is not connected (last connected {when}).": "在 Onden 裡還不能問：回答程式沒連上（上次連上是 {when}）。",
  "Can't be asked inside Onden: no answering program has connected.": "在 Onden 裡還不能問：沒有開回答程式。",
  "Choose what it may do": "選它能做什麼",
  "Fix the connection": "修正連線",
  "Connect another program": "再連一個程式",
  "Connect a program": "連一個程式",
};
