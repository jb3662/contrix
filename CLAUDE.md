你現在接手本專案 Contrix（Tauri v2 + React 18 + TypeScript + Rust 內嵌多協定遠端維運工具）的開發。

### 1. 本機 Windows 編譯環境重要路徑
執行 `cargo` 或 `npm` 前，請務必確認 PATH 包含以下三個路徑（專案根目錄的 `run-tauri.ps1` 也有完整範例）：
- Node.js (`v26.13.1`): `$env:APPDATA\fnm\aliases\default`
- Rust (`1.100.0`, default toolchain: `stable-x86_64-pc-windows-gnullvm`): `$env:USERPROFILE\.cargo\bin`
- LLVM-MinGW Linker: `$env:LOCALAPPDATA\Microsoft\WinGet\Packages\MartinStorsjo.LLVM-MinGW.UCRT_Microsoft.Winget.Source_8wekyb3d8bbwe\llvm-mingw-20261117-ucrt-x86_64\bin`（WinGet 升級後版本資料夾會變；`run-tauri.ps1` 以搜尋方式定位，較可靠）

### 2. 目前專案架構與已完成功能
- **後端 (`src-tauri/src/`)**：
  - `config.rs` & `vault.rs`: 可攜式 `rdp-config.json` 管理、多層資料夾 (`parentId`) 遞迴憑證繼承 (`resolve_host_credential`)、內建可攜式 AES-256-GCM 密碼加解密。
  - `rdp.rs`: 使用 `ironrdp = "0.17"` 與 `ironrdp-tokio = "0.10"` 實作內嵌 RDP 連線（支援 NLA/CredSSP 失敗自動降級為標準 TLS、Windows Server `DeactivateAll` 重新啟用序列、FastPath 滑鼠與鍵盤 Scancode 輸入、HiDPI 解析度切換）。
  - `ssh.rs` & `sftp.rs`: 使用 `russh = "0.49"` 與 `russh-sftp = "2.0"` 實作內嵌 SSH 終端機與 SFTP 檔案傳輸（支援純 SFTP `subsystem sftp` 模式）。
- **前端 (`src/`)**：
  - `App.tsx`, `components/RdpCanvasPane.tsx`, `components/SshTerminalPane.tsx`, `components/SftpBrowserPane.tsx`, `components/Modals.tsx`, `components/CommandPalette.tsx`, `i18n/translations.ts`, `store/useRdpStore.ts`。
  - 已支援中英文切換 (`zh-TW` / `en`)、深淺色主題切換 (`data-theme="dark" | "light"`)、雙擊主機連線、多層拖拉目錄與並排分割畫面。
  - 主題切換同步原生標題列：Windows 標題列由 OS 繪製，CSS 無法改色，`App.tsx` 套用 `data-theme` 時會一併呼叫 `tauriBridge.ts` 的 `setNativeWindowTheme()`（`getCurrentWindow().setTheme()`），需要 `capabilities/default.json` 的 `core:window:allow-set-theme` 權限。
  - 側邊欄拖拉與同層排序：`tauri.conf.json` 必須保持 `"dragDropEnabled": false`（否則 Windows 上 Tauri 會攔截 HTML5 拖放事件）。排序即 `rdp-config.json` 中 `hosts` / `folders` 陣列順序，由後端 `move_host` / `move_folder`（`config.rs`，含循環檢查與單元測試）一次完成換層級與插入位置。
- **RDP 剪貼簿（CLIPRDR，文字與檔案）**：`src-tauri/src/rdp_clipboard.rs`。主機 `enableClipboard` 為 true 時在 connector 註冊 `CliprdrClient` 靜態通道（TLS 與 RC4 兩條路徑皆是）；backend callback 只透過 channel 轉送事件，由 `rdp.rs` 主迴圈呼叫 `ClipboardController`，結果（多個 frame＋UI 通知）經 `apply_clipboard_outcome` 送出。文字：遠端→本機收到 Format List 即 `initiate_paste(CF_UNICODETEXT/CF_TEXT)` 並以 `arboard` 寫入；本機→遠端在 canvas / 視窗取得焦點時送 `syncLocalClipboard`，有變才 `initiate_copy`，遠端要求時才回傳（延遲傳送）。檔案（需協商到 `STREAM_FILECLIP_ENABLED`）：本機→遠端把 `CF_HDROP` 展開成 `FileGroupDescriptorW`（資料夾遞迴、父層在前，名稱超過 259 字元的項目連同子樹先行剔除，讓 index 與 ironrdp 送出的清單一致），遠端貼上時才以 File Contents Request 從磁碟分段讀取；遠端→本機下載到 `%TEMP%\contrix-clipboard\<session>-<時間>`（每次下載清掉 24 小時前的舊資料夾）再以 `CF_HDROP` 放上本機剪貼簿，≤100 MB 且 ≤500 檔自動下載，更大的先在畫面右下角卡片詢問（`acceptClipboardDownload` / `cancelClipboardTransfer`），遠端剪貼簿改變即取消進行中的下載。遠端檔名逐段過濾非法字元與保留裝置名（`sanitize_component`）。剪貼簿錯誤一律不中斷連線。
- **前端 UI 慣例（2026-11 polish 後，修改時請沿用）**：
  - 共用元件在 `components/ui.tsx`：`ProtocolBadge`（中性外框協定徽章，勿再手寫或上色）、`StatusDot`（唯一決定狀態色的地方：綠=連線、黃=連線中、紅=失敗、灰=正常結束）、`SnippetMenu`、`PaneNotice`（浮動提示，含 `error` tone）、`ConfirmButton`（破壞性操作與關閉連線中分頁一律兩步確認）、`ConnectionErrorDetails`、`useFocusTrap`、`useDismiss`。
  - 開啟主機一律走 store 的 `openHost(host, { split, forceNew })`：已有分頁就切過去，沒有才連線；Ctrl 強制新連線、Shift 開在分割畫面。`connectHost` 僅供內部使用。最近使用主機存在 localStorage（`contrix.recentHosts`）。
  - 連線錯誤以 `utils/connectionErrors.ts` 分類成白話標題＋下一步，原始訊息放在「詳細資訊」。
  - RDP 畫面與 SSH 終端機中 `Ctrl+Alt+Home` 釋放鍵盤焦點；`Ctrl+K` / `Ctrl+\` 永遠保留給 App。RDP 自動重連只在斷線後觸發；連線中切換解析度需按「套用並重新連線」。
  - RDP / SSH 窗格工具列：按鈕用 `ui.tsx` 的 `toolBtn`（不換行、不壓縮），文字標籤依 `useElementWidth()` 量到的**工具列本身寬度**決定是否顯示，不要用 `lg:` / `xl:` 視窗斷點（分割畫面會擠壓）。全螢幕時用 `useAutoHideToolbar()`：未釘選時工具列浮在畫面上方（不改變遠端畫面尺寸），進入時顯示 2 秒，滑鼠停在頂端 4px 達 300ms 或鍵盤焦點進入時滑出，離開 1 秒後收起；`ToolbarPinButton` 釘選狀態存在 localStorage（`contrix.fullscreenToolbarPinned`，預設不釘選），所有窗格共用。
  - SFTP 單一操作失敗只顯示錯誤提示、不取代檔案列表；一鍵下載不覆蓋既有檔案（自動加 ` (n)`）。
  - 桌面 App 行為防護在 `hooks/useNativeAppBehavior.ts`：擋掉 F5 / Ctrl+R（重新載入會斷掉所有連線）、Ctrl+P/F/S/U、Ctrl+滾輪縮放、Alt+←/→、拖檔案到非放置區造成的導覽，並停用瀏覽器右鍵選單（文字輸入框保留系統剪下/複製/貼上）。監聽在 window 冒泡階段，RDP canvas 與 xterm 仍先收到按鍵。
  - 側欄是原生樹狀清單（`role="tree"`）：主機與資料夾列皆為單行 `h-7`，IP 靠右且先被截斷；狀態點放在 chevron 欄位、閒置不畫；每層縮排 12px；選取＝淡底色＋左側 3px 藍色短條（`SelectionBar`），不用外框；游標為箭頭。整棵樹只佔一個 Tab 停駐點（roving tabindex），↑↓ Home End 移動、←/→ 收合展開、Enter 開啟（Shift 分割、Ctrl 新連線）、F2 編輯、Menu / Shift+F10 開右鍵選單。主機列 hover 只保留「連線」按鈕，其他操作在右鍵選單（`ContextMenu`，`components/ui.tsx`）。選取會跟著作用中分頁的主機。
  - `Modals.tsx` 內有 `ModalHeader`、`Field`、`inputCls` / `btnPrimary` 等樣式常數與 `useAsyncAction`（儲存時鎖按鈕、失敗顯示錯誤）；新增對話框請沿用。
  - 資料完整性規則：非空目錄不可刪除；沒有目錄時不可新增主機；RDP/SSH 的 `disconnected`（遠端正常結束）以中性卡片呈現，`error` 才用紅色錯誤卡。
  - 不使用 emoji 當圖示（一律 lucide）；全域導覽圖示維持中性灰；所有字串進 `i18n/translations.ts`（中英兩組 key 需同步）；只有圖示的按鈕要加 `aria-label`，hover 才顯示的按鈕要加 `group-focus-within:opacity-100`。
  - 設計規範見 `DESIGN.md`（Operate 模式）。

### 3. 已完成：「Standard RDP Security (傳統 RC4)」相容支援
- 實作位於 `src-tauri/src/rdp_std_security.rs`（`connect()` 連線流程、`StdRdpSecurity` RC4/MAC/金鑰更新、`RdpLink` 透明加解密傳輸層、`RdpStream` TCP/TLS 列舉）；`rdp.rs` 以 `is_standard_security_only()` 偵測 `SSL_NOT_ALLOWED_BY_SERVER` 後自動切換。單元測試：`cargo test --lib rdp_std_security`。
- 為繞過 ironrdp 限制而做的處理（修改時勿移除）：
  - 自行解析 MCS Connect Response 的 GCC blocks（ironrdp 的 `ServerSecurityData` 限制憑證 ≤ 1024 bytes，X.509 憑證鏈會被拒）。
  - License Request 未附憑證時，注入 GCC 階段的伺服器憑證，並修正 proprietary 憑證公鑰的位元組序。
  - `RdpLink::step` 對每個封包都先解密再依 hint 過濾（ironrdp 的 `read_by_hint` 會丟棄不符的封包，造成 RC4 串流錯位）。
  - MAC 不符時以 MAC 驗證向前掃描重新同步 RC4（實測 Windows 會在大型 Fast-Path 更新前多消耗 6 bytes 金鑰串流）。
- 以下為原始需求說明：
- **問題現象**：連線至舊式設定的 Windows 主機 (如 `192.0.2.10:3389`) 時，`connect_begin` 失敗並回傳：
  `RDP X.224 connect_begin 失敗: [negotiation failure] negotiation failure: server only supports Standard RDP Security`
- **原因**：`ironrdp-connector 0.10.0` 原生僅支援 `PROTOCOL_SSL (TLS)` 與 `PROTOCOL_HYBRID (CredSSP)`，未實作 `[MS-RDPBCGR] Section 5.3` 的 Standard RDP Security (RC4)。
- **實作目標**：
  當 `establish_rdp_connection` 在 `connect_begin` 遇到 `server only supports Standard RDP Security` 時，自動切換至 Standard RDP Security (RC4) 流程：
  1. **X.224 Connection Request**：發送 `protocol: SecurityProtocol::empty()` (Standard RDP Security = 0) 並接收 `ConnectionConfirm`。
  2. **MCS Connect Initial / Response**：在 `ClientSecurityData` 宣告 `EncryptionMethod::BIT_128 | EncryptionMethod::BIT_40 | EncryptionMethod::BIT_56`，並從伺服器的 `ServerSecurityData` 取得 `encryption_method`、`server_random (32 bytes)` 與 `server_cert`（可用 `ironrdp::pdu::rdp::server_license::ServerCertificate::decode` 解析出 RSA 公鑰）。
  3. **MCS Erect Domain / Attach User / Channel Join**：完成所有頻道加入。
  4. **Security Exchange PDU (`[MS-RDPBCGR] 2.2.1.10`)**：產生 32-byte `client_random`，以伺服器 RSA 公鑰加密後，封裝在 `BasicSecurityHeaderFlags::EXCHANGE_PKT` 送出。
  5. **派生 RC4 Session Keys (`[MS-RDPBCGR] 5.3.5`)**：利用 `sha1` 與 `md5` 從 `client_random` 與 `server_random` 計算 `mac_key`、Client->Server `encrypt_key`、Server->Client `decrypt_key`（以及每 4096 個封包執行 `update_rc4_key`）。
  6. **加密送出 `ClientInfoPdu` 並處理 Licensing / `ConnectionActivationSequence`**：
     - 對於收到的 X.224 `McsMessage::SendDataIndication` 若帶有 `BasicSecurityHeaderFlags::ENCRYPT`，先以 Server->Client RC4 解密並剝除 `BasicSecurityHeader (4B) + MAC (8B)` 後再交給 `ConnectionActivationSequence` 或 `ActiveStage`。
     - 對於收到的 Fast-Path Output PDU 若 `FastPathHeader` 帶有 `EncryptionFlags::ENCRYPTED`，先剝除 8-byte MAC 並將剩餘 payload 以 Server->Client RC4 解密，再重新封裝成未加密的 `FastPathHeader` 交給 `ActiveStage::process`。
     - 對於送出的 `ClientInfoPdu` 或 `FastPathInput`，若處於 RC4 模式則加上 Salted MAC 並以 Client->Server RC4 加密後送出。