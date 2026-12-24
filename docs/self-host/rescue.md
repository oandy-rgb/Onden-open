# 整台伺服器不見時：救回來

> 狀態：現行（最後確認 2026-12-24）
> 涵蓋：scripts/pull-backup.sh, scripts/rescue.sh

備份放在伺服器自己的磁碟上，整台不見時會一起不見。所以要做兩件事：**平常**把加密的複本存到自己的電腦，**出事時**用一行指令裝到新主機。
兩件都在你自己的電腦上、Onden 的原始碼資料夾裡做。電腦要是 Linux，裝有 `git`、`ssh`、[`age`](https://age-encryption.org)。

## 平常：設定一次

```sh
scripts/pull-backup.sh setup 使用者@你的主機 /放/onden/的路徑/backups
```

`setup` 會印出鑰匙檔的位置。**把鑰匙存進密碼管理器，再刪掉那個檔。** 鑰匙不見，複本就打不開。
設定完**馬上跑一次** `scripts/pull-backup.sh`，拿到第一份：計時器要等到下一個 6 小時的整點才會第一次抓。
之後每 6 小時看一次有沒有新的備份，留最新 7 份。偶爾用 `onden-pull-backup check <鑰匙檔>` 確認打得開。

照 README 架的主機，`backups` 資料夾通常是 Docker 用 root 建的，裡面的備份只有擁有者能讀。用一般帳號抓會看到
`Permission denied`：在主機上跑一次 `sudo chown -R 使用者 /放/onden/的路徑/backups`。之後的備份會交給這個資料夾的擁有者，不用再改。

## 出事時

**先確認舊主機是關著的**（或上面的服務停掉）。它回來時是另一台照常運作的伺服器：兩邊各自收寫入、各自送推播。

電腦上沒有原始碼的話：`git clone https://github.com/oandy-rgb/Onden-open.git onden && cd onden`。

1. 新的、空的 Linux 主機（4 GB 記憶體以上）。在上面裝 Docker：`curl -fsSL https://get.docker.com | sh`；
   讓你的帳號能用：`sudo usermod -aG docker $USER`（登出再登入）；建資料夾：`sudo install -d -o $USER /srv/onden`。
2. 在你的電腦上 `ssh 使用者@新主機` 一次，確認不用打密碼（不行就先 `ssh-copy-id`）。
   新主機沿用舊網址或 IP 時，ssh 會說主機金鑰改變了：`ssh-keygen -R 主機` 之後再連。
3. 把鑰匙從密碼管理器存成一個檔。
4. ```sh
   git pull
   scripts/rescue.sh 使用者@新主機 鑰匙檔 --url https://你的網址
   ```
   `--url` 可以不給（先用 `http://localhost:5180`）。過程要在新主機上建映像，要等好幾分鐘。
   指令預設用 `~/.local/share/onden-backups/` 裡最新的一份；要用舊的，把那個資料夾接在鑰匙檔後面：
   `scripts/rescue.sh 使用者@新主機 鑰匙檔 ~/.local/share/onden-backups/<時間>`。
5. **失敗了就照畫面說的修，再跑同一行。** 伺服器啟動之前失敗時，那台主機上的資料還不完整，下一次跑會重新放一次，所以先不要使用。
   啟動之後再跑只會啟動和檢查，不會蓋掉你之後寫的東西。
   不是這支指令啟動的（例如手動 `docker compose up`）也一樣不蓋：再跑會拒絕，並說怎麼辦。
   重新放之前，附件資料夾裡原有的東西搬到 `/srv/onden/rescue-aside/`，最後的清單會列出來。
6. 照最後印出的清單做完，刪掉鑰匙檔。

## 要知道的

- **備份之後寫的東西沒有。** 哪支手機或電腦上還看得到較新的內容，在它重新登入前先複製出來。
- 密碼不變，但每台裝置要重新登入。舊 `.env` 裡的密鑰不在備份裡：存過的 AI 金鑰、外部行事曆網址要重貼，推播要關掉再打開，
  GitHub／Google 登入等自己加過的設定要重填。你若另外保管了舊的 `ONDEN_SECRET_KEY`，在貼任何東西之前放回 `/srv/onden/shared/.env`，就不用重貼。
- 網址：用 `--url` 給的那個。主機只在 `127.0.0.1:5180` 提供服務，HTTPS 請照 [https.md](https.md) 的 Tailscale 或反向代理接上（內建的 Caddy 路線要改 `.env`）。
- 救回來的主機版面和原本照 README 架的不一樣：程式在 `/srv/onden/current`，設定在 `/srv/onden/shared/.env`，compose 指令要帶
  `-p onden-vps --env-file /srv/onden/shared/.env`。[upgrade.sh](upgrade.md) 在這個版面上不能用，目前還沒有給自架者的升級指令。
