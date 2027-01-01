# Onden

[中文](#中文) · [English](#english)

## 中文

Onden 是開源的 Markdown 筆記軟體，可以自己用，也可以架起來和別人一起用。

- **權限**：筆記放在哪個空間，決定誰看得到、誰能改。
- **歷史**：改過的內容留有版本，可以看是誰改的，也可以還原舊版。
- **一起編輯**：成員和 AI 寫同一批筆記。AI 加入空間時只能提建議，由人接受或拒絕；擁有者可以改成讓它直接寫
  （用 API 金鑰跑的 AI 永遠只能提建議）。AI 功能預設關閉。

多人同時在同一則筆記裡打字的即時共編還是實驗功能，預設關閉。
專案仍在開發中，**還沒有正式版本**：沒有可以直接下載的安裝檔或映像，下面每一種方式都要從原始碼建置。

### 怎麼開始

先把這個 repository 下載下來，指令都在它的根目錄執行。

#### 自己架伺服器（多人、多裝置）

需要 Docker 與 Docker Compose。

```sh
cp .env.example .env
```

打開 `.env`，把 `POSTGRES_PASSWORD` 換成自己的密碼（可用 `openssl rand -hex 32` 產生；
只用英文字母和數字，`/`、`#`、`?` 會讓後端連不上資料庫），
並加一行 `ONDEN_VERSION=local`。然後：

```sh
docker compose up -d --build
```

第一次建置要一段時間。建好後打開 `http://localhost`，按「註冊」建立帳號。
第一個帳號是擁有者，之後不開放自行註冊；不會寄驗證信。

- 80 埠被占用時，在 `.env` 改 `APP_PORT`，並把 `APP_URL` 改成同一個網址。
- 手機或其他電腦要連，需要 HTTPS：見 [HTTPS 設定](docs/self-host/https.md)。
- 忘記密碼：見[帳號救援](docs/self-host/recovery.md)。

#### 不用伺服器：瀏覽器版

筆記、任務、白板等都在瀏覽器裡跑，沒有帳號，筆記只存在這個瀏覽器。
這一版沒有多人、發布網站、推播、RSS 和外部行事曆，AI 預設關閉且不是每種用法都能用。需要 Node.js 22。

```sh
npm ci
npm run build:browser
python3 -m http.server 8080 --directory packages/frontend/dist-browser
```

打開 `http://localhost:8080`。要放到別台主機，把 `packages/frontend/dist-browser` 整個資料夾放到任何能用 HTTPS 送靜態檔的主機。

#### 不用伺服器：桌面版（試做，只在 Linux 建過）

需要 Node.js 22。

```sh
npm ci
npm run desktop:install
npm run desktop:build
```

產出的 AppImage 在 `packages/desktop/release/`。打開後建立一個只存在這台電腦的帳號（電子郵件格式正確即可，不會寄信）。
Windows 與 macOS 沒有建過。細節見[桌面版說明](docs/desktop/README.md)。

### 寫法

| 寫什麼 | 效果 |
| --- | --- |
| 行尾 `{考點}` | 替這一段加上標籤。標題寫在那一行行尾；段落和清單項目有好幾行時，寫在最後一行；引用寫在第一行 |
| 行尾 `{考點, 作業系統}` | 多個標籤寫在同一組；分成兩組時只有最後一組算數 |
| `- [ ] 交作業 {{task}}` | 這一行是任務，會出現在「日程」 |
| `什麼是死結？ {{review}}` | 這一段是複習卡 |
| `[[筆記名稱]]` | 連到另一則筆記 |
| `[[筆記名稱/段落開頭]]` | 連到那則筆記裡的一段或一個標題 |

`{{task}}`、`{{review}}` 也可以寫成 `{{任務}}`、`{{複習}}`。

### 資料在哪裡、怎麼備份

| 方式 | 資料在哪裡 | 怎麼備份 |
| --- | --- | --- |
| 自己的伺服器 | Docker volume `postgres_data`（資料庫）與 `content_data`（上傳的檔案等） | `backup` 服務每 24 小時寫到 `./backups`，保留 14 份 |
| 瀏覽器版 | 這個瀏覽器的儲存空間。清除網站資料就沒了；空間不足時瀏覽器也可能自己清掉。iPhone、iPad 上七天沒打開，Safari 可能清掉，加到主畫面可以避免 | 自己下載備份（點上方頭像裡說明筆記存在哪裡的那一行） |
| 桌面版 | Linux 上是 `~/.config/Onden/` | 關掉 Onden 後複製整個資料夾 |

伺服器版的備份：

- `./backups` 和資料在同一台主機，請另外複製到別處。備份檔**沒有加密**，裡面有全部筆記和登入用的密鑰；`.env` 不在備份裡，要另外保管。
- 手動備份：`scripts/backup.sh`。
- 還原分兩步，先資料庫、再上傳的檔案（換成你的檔名）：

```sh
docker compose stop backend
scripts/restore.sh backups/onden-<時間>.sql.gz --yes
docker compose start backend
gunzip -c backups/onden-content-<時間>.tar.gz | docker compose exec -T backend tar -xf - -C /app/packages/backend
docker compose restart backend nginx
```

升級（從原始碼跑的）：先 `scripts/backup.sh`，再 `git pull`、`docker compose up -d --build`、`docker compose restart nginx`。
資料庫只往新版本升，要退回舊版就得還原升級前的備份。

### 整份帶走

下面兩種下載都只包含**你自己看得到**的筆記；其他成員的個人筆記不在裡面。

- **只要 Markdown 與附件**：指令面板的「下載全部筆記（.zip）」。
- **搬到另一套 Onden**：在「設定 › 資料與備份」下載完整備份，到另一邊「從備份還原」。
  要連複習進度、資訊來源訂閱與版本歷史一起帶：下載時確認「包含版本歷史」是開的（超過 200 MB 時預設關），
  目標必須是全新的工作區，還原時選搬整個工作區。

完整備份**帶不走**的：操作紀錄、成員帳號（要重新邀請）、AI 金鑰、推播訂閱、資訊來源的已讀與靜音、
外部行事曆訂閱、白板分區、還沒處理的 AI 建議。其他限制見[備份與搬家](docs/architecture/backup-move.md)。

### 開發

[前端](packages/frontend/README.md) · [後端](packages/backend/README.md) ·
[功能地圖](docs/architecture/feature-map.md) · [開發規則](AGENTS.md) · [功能盤點](docs/research/full-feature-audit.md)

### 授權

Onden 以 GNU Affero General Public License 第 3 版（AGPL-3.0）授權。你可以使用、修改與散布；
把修改過的版本架成服務給別人用時，要讓那些使用者拿得到你那一版的原始碼。

完整條款見 [LICENSE](LICENSE)。隨 Onden 一起散布的第三方元件與它們的授權列在
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)（`npm run notices` 重新產生）。

## English

Onden is open-source Markdown note-taking software. Use it alone, or host it and work with other people.

- **Permissions**: the space a note lives in decides who can see it and who can change it.
- **History**: changes are kept as versions; you can see who made them and restore an older one.
- **Editing together**: members and AI work on the same notes. An AI that joins a space can only suggest changes, which a person accepts or rejects; the owner can let it write directly
  (AI run with an API key can only ever suggest). AI features are off by default.

Live co-typing by several people in one note is still experimental and off by default.
The project is under development and **has no official release yet**: there is no installer or image to download, so every option below builds from source.

### Getting started

Download this repository first; run all commands in its root folder.

#### Your own server (several people, several devices)

You need Docker and Docker Compose.

```sh
cp .env.example .env
```

Open `.env`, set `POSTGRES_PASSWORD` to a password of your own (`openssl rand -hex 32` makes one;
letters and digits only, since `/`, `#` or `?` keep the backend from reaching the database),
and add the line `ONDEN_VERSION=local`. Then:

```sh
docker compose up -d --build
```

The first build takes a while. Then open `http://localhost` and press the sign-up link on the sign-in screen.
The first account is the owner, and nobody else can sign up on their own afterwards. No verification mail is sent.

- If port 80 is taken, change `APP_PORT` in `.env` and set `APP_URL` to the same address.
- Phones and other computers need HTTPS: see [HTTPS setup](docs/self-host/https.md) (Chinese).
- Forgotten password: see [account recovery](docs/self-host/recovery.md) (Chinese).

#### No server: browser version

Notes, tasks, boards and so on run in the browser, with no account; notes are stored only in that browser.
This version has no multiple people, website publishing, push notifications, RSS or outside calendars; AI is off by default and not every way of running it works. Needs Node.js 22.

```sh
npm ci
npm run build:browser
python3 -m http.server 8080 --directory packages/frontend/dist-browser
```

Open `http://localhost:8080`. To host it elsewhere, put the whole `packages/frontend/dist-browser` folder on any static host that serves over HTTPS.

#### No server: desktop app (a trial version, built on Linux only)

Needs Node.js 22.

```sh
npm ci
npm run desktop:install
npm run desktop:build
```

The AppImage appears in `packages/desktop/release/`. On first start, create an account that exists only on that computer (any well-formed email address; nothing is sent).
It has not been built on Windows or macOS. Details: [desktop notes](docs/desktop/README.md) (Chinese).

### Writing syntax

| You write | What it does |
| --- | --- |
| `{exam}` at the end of a line | Tags that block: a heading's line, the last line of a paragraph or list item, the first line of a quote |
| `{exam, systems}` at the end of a line | Several tags go in one group; of two separate groups only the last counts |
| `- [ ] Hand in homework {{task}}` | The line is a task and shows up in the schedule view |
| `What is a deadlock? {{review}}` | The paragraph is a review card |
| `[[Note name]]` | Links to another note |
| `[[Note name/How the paragraph starts]]` | Links to one paragraph or heading in that note |

### Where your data is, and backups

| Option | Where the data is | How to back it up |
| --- | --- | --- |
| Your own server | Docker volumes `postgres_data` (database) and `content_data` (uploads and other files) | The `backup` service writes to `./backups` every 24 hours and keeps 14 |
| Browser version | This browser's storage. Clearing site data erases it, and the browser may clear it when space runs low. On iPhone and iPad, Safari may clear it after seven days without a visit; adding Onden to the Home Screen avoids that | Download backups yourself (avatar menu, the line saying where your notes are stored) |
| Desktop app | `~/.config/Onden/` on Linux | Quit Onden, then copy the whole folder |

Server backups:

- `./backups` is on the same machine as the data, so copy it somewhere else. The files are **not encrypted** and contain every note and the sign-in secret. `.env` is not in them; keep it separately.
- Manual backup: `scripts/backup.sh`.
- Restoring takes two steps, database then uploaded files (use your file names):

```sh
docker compose stop backend
scripts/restore.sh backups/onden-<time>.sql.gz --yes
docker compose start backend
gunzip -c backups/onden-content-<time>.tar.gz | docker compose exec -T backend tar -xf - -C /app/packages/backend
docker compose restart backend nginx
```

Upgrading a source install: run `scripts/backup.sh`, then `git pull`, `docker compose up -d --build` and `docker compose restart nginx`.
The database only moves forward; going back to an older version means restoring the backup taken before the upgrade.

### Taking everything with you

Both downloads below contain only the notes **you can see**; other members' personal notes are not in them.

- **Markdown and attachments only**: "Download all notes (.zip)" in the command palette.
- **Moving to another Onden**: download a full backup under Settings › Data and backup, then use "Restore from a backup" on the other side.
  To bring review progress, feed subscriptions and version history too: make sure "include version history" is on when downloading
  (it is off by default above 200 MB), restore into a brand-new workspace, and choose to move the whole workspace.

A full backup does **not** carry: the activity log, member accounts (invite them again), AI keys, push subscriptions,
read and muted state of feeds, external calendar subscriptions, whiteboard sections, or AI suggestions you have not handled.
Other limits: [backup and moving](docs/architecture/backup-move.md) (Chinese).

### Development

[Frontend](packages/frontend/README.md) · [Backend](packages/backend/README.md) ·
[Feature map](docs/architecture/feature-map.md) · [Development rules](AGENTS.md) · [Feature audit](docs/research/full-feature-audit.md)

### License

Onden is licensed under the GNU Affero General Public License version 3 (AGPL-3.0). You may use, modify and distribute it;
if you run a modified version as a service for others, those users must be able to get the source of your version.

Full terms: [LICENSE](LICENSE). Third-party components distributed with Onden and their licences are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) (regenerate with `npm run notices`).
