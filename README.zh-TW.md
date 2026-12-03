# Contrix — 內嵌多協定遠端維運工具（RDP / SSH / SFTP）

[English](README.md) | **繁體中文**

為個人維運打造的可攜式桌面工具：在同一個視窗裡用分頁與分割畫面操作 **RDP 遠端桌面、SSH 終端機與 SFTP 檔案傳輸**。單一 `.exe` 加上一個 JSON 設定檔，免安裝、可放隨身碟或同步資料夾。

技術架構：**Tauri v2（Rust）＋ React 18 ＋ TypeScript ＋ Tailwind CSS**。RDP 使用 [`ironrdp`](https://github.com/Devolutions/IronRDP) 解碼後渲染在 HTML5 `<canvas>`，SSH / SFTP 使用 [`russh`](https://github.com/Eugeny/russh) 與 `russh-sftp`，終端機為 xterm.js。

---

## 功能

### RDP 遠端桌面
- **內嵌畫面**：遠端桌面直接顯示在分頁中，支援等比例縮放（Fit / 1:1）、HiDPI 與固定解析度（1080p / 1440p / 900p）。連線中切換解析度需按「套用並重新連線」，不會因誤選下拉選單而斷線。
- **安全協定自動降級**：依序嘗試 **NLA (CredSSP) → TLS → Standard RDP Security (RC4)**，不需手動設定（詳見下方[舊式 RC4 主機](#舊式-standard-rdp-security--rc4-主機)）。
- **雙向剪貼簿（`CLIPRDR`，文字與檔案）**
  - 文字：遠端複製的文字自動進入本機剪貼簿；本機複製的文字在焦點切回遠端桌面時同步給遠端。
  - 檔案：本機在檔案總管複製檔案或資料夾，切回遠端桌面後即可在遠端貼上（遠端貼上時才從本機讀取）。遠端複製的檔案會下載到本機暫存資料夾 `%TEMP%\contrix-clipboard` 再放上本機剪貼簿；100 MB 以內自動下載，更大時先在畫面右下角詢問。
  - 可於每台主機設定中關閉。
- **背景分頁省電**：切到其他分頁時連線持續，但暫停畫面重繪；切回時立即同步完整畫面。
- **斷線自動重連**（可開關，只在斷線後觸發）、**Ctrl+Alt+Del**、**指令片段自動輸入**（透過鍵盤通道打字到遠端）。

### SSH 終端機
- xterm.js 終端機，可在工具列「外觀」選單調整字型、字級與背景色；終端機內 `Ctrl` `+` / `-` / `0` 直接調整字級。
- 同一台主機可開多個終端機分頁；指令片段一鍵送出。
- 內建 **SFTP 側欄**，不用另開連線即可瀏覽與傳檔。
- 支援私鑰登入（`id_ed25519`、PEM 等），並相容舊式伺服器：自動退回 DH group14/group1、AES-CBC / 3DES，以及 1024-bit RSA 主機金鑰。

### SFTP 檔案傳輸
- 可作為獨立的 SFTP 主機，或在 SSH 分頁中開啟側欄。
- 上傳、下載、建立資料夾、重新命名、刪除（刪除需兩步確認）。
- **多選批次下載**與**整個資料夾遞迴下載**；可下載到指定位置，或一鍵存到「SFTP 預設下載資料夾」（設定中指定，預設 `D:\RDP_Share`），同名檔案自動加 ` (n)`，不覆蓋既有檔案。
- 單一操作失敗只顯示錯誤提示，不會清掉檔案列表。

### 工作區
- **分頁、左右並排分割、獨立視窗**：分頁可拖拉排序；任一分頁可拆成獨立視窗，視窗標題顯示目前主機（例如 `Prod-DB-01 (RDP) — Contrix`）。
- **全螢幕**：工具列預設自動隱藏，滑鼠移到螢幕頂端時滑出；用圖釘可改為常駐。
- **主機樹狀清單**
  - 多層資料夾，主機與資料夾可拖拉移動及同層排序。
  - 右鍵選單：連線、分割開啟、新連線、複製位址、複製主機、編輯。
  - 完整鍵盤操作：↑↓ 移動、←/→ 收合展開、Enter 開啟、F2 編輯。
  - 已連線的主機以狀態點標示（綠＝連線、黃＝連線中、紅＝失敗）。
- **`Ctrl+K` 快速啟動器**搜尋主機；**`Ctrl+Shift+K` 快速連線**可直接輸入 `10.0.0.5` 或 `root@host:22` 臨時連線，不必先建立主機。
- 連線失敗時以白話說明原因與下一步，原始錯誤訊息收在「詳細資訊」。
- 中文 / English 介面、深色 / 淺色主題（原生標題列同步變色）。
- 桌面 App 行為：`F5` / `Ctrl+R` 不會重新載入（避免斷掉所有連線）、停用瀏覽器右鍵選單與縮放。

### 設定與憑證
- **單一可攜式設定檔 `rdp-config.json`**：預設放在執行檔同目錄；可在設定中切換到 OneDrive、Git 等資料夾。資料夾、主機、IP 為明文 JSON，方便手動編輯或版控比對。
- **憑證繼承**：資料夾可設定預設憑證，子資料夾與主機自動繼承；主機也可指定單獨憑證。
- **連線時輸入（不儲存）**：主機可設為每次連線時才輸入密碼，可選擇記住帳號與網域；密碼只保留在記憶體中供本次執行使用。

> ⚠️ **關於密碼加密**：設定檔中的密碼以 AES-256-GCM 加密，但金鑰內建於程式中（為了免輸入主密碼、任何電腦都能直接開啟）。這能避免密碼以明文出現在檔案裡，**但無法防範取得設定檔的人**：任何持有 Contrix 的人都能解開。請把 `rdp-config.json` 當作機密檔案保管；不想存密碼的主機請使用「連線時輸入（不儲存）」。

---

## 安全性注意事項

Contrix 預設為內網與 VPN 直連的維運環境設計，以下行為以便利優先：

- **RDP 不驗證伺服器 TLS 憑證**（接受自簽憑證）。
- **SSH 自動接受主機金鑰**，不比對 `known_hosts`。
- 設定檔密碼的加密金鑰內建於程式（見上方說明）。

請只在受信任的網路中使用。

### 舊式 Standard RDP Security / RC4 主機

若遠端主機設定為「RDP 安全性層」（伺服器回應 *server only supports Standard RDP Security*），Contrix 會自動改用傳統 RC4 加密重新連線，支援 40 / 56 / 128-bit 加密等級，伺服器憑證為 proprietary 或 X.509 憑證鏈皆可。以 RC4 連線成功時，狀態列會標示 **`[Standard RDP Security / RC4]`**。

> ⚠️ Standard RDP Security 不驗證伺服器身分、沒有 NLA 預先驗證，RC4 加密強度也已不足，僅建議在受信任的內網使用。若能調整主機設定，建議改用 TLS 或 NLA：
> 群組原則 `電腦設定 → 系統管理範本 → Windows 元件 → 遠端桌面服務 → 遠端桌面工作階段主機 → 安全性 → 「遠端 (RDP) 連線需要使用指定的安全性層」` 設為 **SSL**。
>
> 目前不支援 **FIPS** 加密等級的主機。

---

## 鍵盤快速鍵

| 快速鍵 | 功能 |
| --- | --- |
| `Ctrl+K` | 快速啟動器（搜尋主機） |
| `Ctrl+Shift+K` | 快速連線（臨時輸入位址） |
| `Ctrl+\` | 收合 / 展開側欄 |
| `F11` | 全螢幕 |
| `Ctrl+Alt+Home` | 從 RDP 畫面或 SSH 終端機釋放鍵盤焦點 |
| `Enter` / `Shift+Enter` / `Ctrl+Enter` | 側欄：開啟主機 / 在分割畫面開啟 / 強制新連線 |
| `F2` | 側欄：編輯主機或資料夾 |
| `Menu` 或 `Shift+F10` | 側欄：開啟右鍵選單 |

`Ctrl+K`、`Ctrl+\`、`F11` 永遠保留給 Contrix，不會傳到遠端；其他按鍵在 RDP 畫面或終端機有焦點時都會送往遠端。

---

## 開發與建置

### 只啟動前端預覽（不需 Rust）

`src/services/tauriBridge.ts` 在瀏覽器環境會改用模擬資料，可直接預覽 UI：

```powershell
npm install
npm run dev
```

### 建置桌面版

需要的工具（本專案使用 GNU ABI 工具鏈，不需要 Visual Studio）：

```powershell
# Node.js（以 fnm 管理）
winget install --id Schniz.fnm -e
fnm install --lts

# Rust，預設工具鏈設為 gnullvm
winget install --id Rustlang.Rustup -e
rustup default stable-x86_64-pc-windows-gnullvm

# LLVM-MinGW 連結器
winget install --id MartinStorsjo.LLVM-MinGW.UCRT -e
```

`npm run tauri*` 會透過 `run-tauri.ps1` 自動把 Cargo、fnm 與 LLVM-MinGW 加進 PATH：

```powershell
npm run tauri:dev        # 開發模式啟動桌面視窗
npm run tauri:portable   # 可攜式執行檔：src-tauri/target/release/contrix.exe
npm run tauri:build      # 含安裝程式的完整打包
```

單元測試：

```powershell
cd src-tauri
cargo test --lib
```

### 專案結構

| 路徑 | 內容 |
| --- | --- |
| `src-tauri/src/rdp.rs` | RDP 連線、輸入與畫面串流 |
| `src-tauri/src/rdp_std_security.rs` | Standard RDP Security (RC4) 相容層 |
| `src-tauri/src/rdp_clipboard.rs` | RDP 剪貼簿（文字與檔案） |
| `src-tauri/src/ssh.rs`、`sftp.rs` | SSH 終端機與 SFTP |
| `src-tauri/src/config.rs`、`vault.rs` | 設定檔、憑證繼承與密碼加密 |
| `src-tauri/patches/ssh-key` | 調整過的 `ssh-key` 套件（允許 1024-bit RSA） |
| `src/App.tsx` | 主畫面、側欄樹狀清單、分頁與分割 |
| `src/components/` | RDP / SSH / SFTP 窗格、對話框、共用元件（`ui.tsx`） |
| `src/i18n/translations.ts` | 中英文字串 |

設計規範見 [`DESIGN.md`](DESIGN.md)，開發慣例見 [`CLAUDE.md`](CLAUDE.md)。

---

## 授權

本專案採用 [MIT License](LICENSE) 授權。
