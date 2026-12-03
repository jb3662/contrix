import { invoke, Channel } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AppBootstrapInfo,
  FolderEntry,
  GlobalSettings,
  HostEntry,
  RdpConfigFile,
  RdpInputCommand,
  RdpStreamEvent,
  SftpListResponse,
  SnippetEntry,
  SshInputCommand,
  SshStreamEvent,
} from "../types/rdp";

const isTauriRuntime = (): boolean => {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
};

/**
 * Browser-preview mirror of `move_in_order` in `src-tauri/src/config.rs`: array order is the
 * sidebar display order. The item is updated, then inserted before `beforeId`, or after its last
 * sibling (end of array when it has none).
 */
const moveInOrder = <T extends { id: string }>(
  items: T[],
  id: string,
  beforeId: string | null,
  update: (item: T) => T,
  isSibling: (a: T, b: T) => boolean
): T[] => {
  const pos = items.findIndex((it) => it.id === id);
  if (pos < 0 || beforeId === id) return items;
  const rest = items.filter((_, i) => i !== pos);
  const item = update(items[pos]);
  let insertAt = beforeId ? rest.findIndex((it) => it.id === beforeId) : -1;
  if (insertAt < 0) {
    let last = -1;
    rest.forEach((it, i) => {
      if (isSibling(it, item)) last = i;
    });
    insertAt = last >= 0 ? last + 1 : rest.length;
  }
  rest.splice(insertAt, 0, item);
  return rest;
};

/**
 * Syncs the native window chrome (Windows title bar) with the app theme.
 * The title bar is drawn by the OS, so CSS `data-theme` alone cannot recolor it.
 */
export const setNativeWindowTheme = async (theme: "dark" | "light"): Promise<void> => {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().setTheme(theme);
  } catch (err) {
    console.warn("Failed to set native window theme:", err);
  }
};

/**
 * Sets this window's title (Windows title bar, taskbar and Alt+Tab), or the document title in
 * browser preview. Each window — main or undocked — sets its own.
 */
export const setNativeWindowTitle = async (title: string): Promise<void> => {
  if (typeof document !== "undefined") document.title = title;
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().setTitle(title);
  } catch (err) {
    console.warn("Failed to set native window title:", err);
  }
};

// Fallback browser state so `npm run dev` works seamlessly even before Rust toolchain is installed
const STORAGE_KEY = "contrix_portable_config_v1";
let browserUnlocked = false;
let browserConfigPath = ".\\rdp-config.json";

const DEFAULT_CONFIG: RdpConfigFile = {
  version: 1,
  settings: {
    idleLockMinutes: 15,
    sftpDownloadPath: "D:\\RDP_Share",
    enableClipboardByDefault: true,
    healthCheckIntervalSeconds: 30,
    language: "zh-TW",
    theme: "dark",
  },
  vault: {
    kdf: "argon2id",
    salt: "",
    verifier: "",
  },
  credentials: [
    {
      id: "cred-prod-admin",
      name: "正式環境共用 Admin",
      domain: "CORP",
      username: "administrator",
      encryptedPassword: "aes256gcm_nonce:encrypted_payload_demo",
    },
  ],
  folders: [
    {
      id: "folder-prod",
      name: "正式環境 (Prod)",
      parentId: null,
      defaultCredentialId: "cred-prod-admin",
      color: "#ef4444",
    },
    {
      id: "folder-staging",
      name: "預備環境 (Staging)",
      parentId: null,
      defaultCredentialId: "cred-prod-admin",
      color: "#f59e0b",
    },
    {
      id: "folder-dev",
      name: "測試環境 (Dev)",
      parentId: null,
      defaultCredentialId: null,
      color: "#10b981",
    },
  ],
  hosts: [
    {
      id: "host-prod-db-01",
      folderId: "folder-prod",
      name: "Prod-DB-01",
      host: "10.10.1.50",
      port: 3389,
      credentialId: "inherit",
      enableClipboard: true,
      tags: ["SQLServer", "Primary"],
      notes: "核心交易資料庫伺服器",
    },
    {
      id: "host-prod-web-01",
      folderId: "folder-prod",
      name: "Prod-IIS-Web01",
      host: "10.10.1.21",
      port: 3389,
      credentialId: "inherit",
      enableClipboard: true,
      tags: ["IIS", "API"],
      notes: "外部 API 站台 #1",
    },
    {
      id: "host-staging-app",
      folderId: "folder-staging",
      name: "Staging-App-01",
      host: "10.20.1.15",
      port: 3389,
      credentialId: "inherit",
      enableClipboard: true,
      tags: ["UAT", "Worker"],
      notes: "UAT 測試伺服器",
    },
    {
      id: "host-dev-win",
      folderId: "folder-dev",
      name: "Dev-BuildRunner",
      host: "127.0.0.1",
      port: 3389,
      credentialId: "inherit",
      enableClipboard: true,
      tags: ["CI/CD", "Local"],
      notes: "自動化建置與打包機",
    },
  ],
  snippets: [
    {
      id: "snip-iis-reset",
      name: "重啟 IIS 服務",
      command: "iisreset /noforce\n",
      description: "於管理員 PowerShell 無強制重啟 IIS",
    },
    {
      id: "snip-ports",
      name: "檢查 TCP 監聽埠",
      command:
        "Get-NetTCPConnection -State Listen | Sort-Object LocalPort | Format-Table LocalAddress,LocalPort,OwningProcess -AutoSize\n",
      description: "列出目前所有開啟的 TCP Listening Port",
    },
    {
      id: "snip-eventlog",
      name: "查詢最近系統錯誤日誌",
      command:
        "Get-EventLog -LogName System -EntryType Error -Newest 15 | Format-Table TimeGenerated,Source,Message -Wrap\n",
      description: "列出最近 15 筆 System Error EventLog",
    },
  ],
};

function loadBrowserConfig(): RdpConfigFile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as RdpConfigFile;
    }
  } catch {
    // ignore
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_CONFIG, null, 2));
  return DEFAULT_CONFIG;
}

function saveBrowserConfig(cfg: RdpConfigFile): RdpConfigFile {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg, null, 2));
  return cfg;
}

export const tauriApi = {
  async getBootstrapInfo(): Promise<AppBootstrapInfo> {
    if (isTauriRuntime()) {
      return invoke<AppBootstrapInfo>("get_bootstrap_info");
    }
    const cfg = loadBrowserConfig();
    return {
      configPath: browserConfigPath,
      config: cfg,
    };
  },

  async switchPortableConfigPath(newPath: string): Promise<AppBootstrapInfo> {
    if (isTauriRuntime()) {
      return invoke<AppBootstrapInfo>("switch_portable_config_path", { newPath });
    }
    browserConfigPath = newPath;
    return this.getBootstrapInfo();
  },

  async updateGlobalSettings(settings: GlobalSettings): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("update_global_settings", { settings });
    }
    const cfg = loadBrowserConfig();
    cfg.settings = settings;
    return saveBrowserConfig(cfg);
  },

  async upsertCredential(params: {
    id?: string;
    name: string;
    domain: string;
    username: string;
    plaintextPassword?: string;
  }): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("upsert_credential", params);
    }
    const cfg = loadBrowserConfig();
    const id = params.id || `cred-${crypto.randomUUID().slice(0, 8)}`;
    const existing = cfg.credentials.find((c) => c.id === id);
    const encryptedPassword = params.plaintextPassword
      ? `${btoa("nonce12bytes")}:${btoa(params.plaintextPassword)}`
      : existing?.encryptedPassword || "";
    const entry = {
      id,
      name: params.name,
      domain: params.domain,
      username: params.username,
      encryptedPassword,
    };
    const idx = cfg.credentials.findIndex((c) => c.id === id);
    if (idx >= 0) {
      cfg.credentials[idx] = entry;
    } else {
      cfg.credentials.push(entry);
    }
    return saveBrowserConfig(cfg);
  },

  async deleteCredential(credentialId: string): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("delete_credential", { credentialId });
    }
    const cfg = loadBrowserConfig();
    cfg.credentials = cfg.credentials.filter((c) => c.id !== credentialId);
    return saveBrowserConfig(cfg);
  },

  async upsertFolder(folder: FolderEntry): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("upsert_folder", { folder });
    }
    const cfg = loadBrowserConfig();
    const idx = cfg.folders.findIndex((f) => f.id === folder.id);
    if (idx >= 0) {
      cfg.folders[idx] = folder;
    } else {
      cfg.folders.push(folder);
    }
    return saveBrowserConfig(cfg);
  },

  async deleteFolder(folderId: string): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("delete_folder", { folderId });
    }
    const cfg = loadBrowserConfig();
    cfg.folders = cfg.folders.filter((f) => f.id !== folderId);
    return saveBrowserConfig(cfg);
  },

  async upsertHost(host: HostEntry): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("upsert_host", { host });
    }
    const cfg = loadBrowserConfig();
    const idx = cfg.hosts.findIndex((h) => h.id === host.id);
    if (idx >= 0) {
      cfg.hosts[idx] = host;
    } else {
      cfg.hosts.push(host);
    }
    return saveBrowserConfig(cfg);
  },

  /** Caches a connect-time login for a `credentialId: "prompt"` host (backend memory only, never saved). */
  async setPromptedCredential(
    hostId: string,
    cred: { domain: string; username: string; password: string }
  ): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("set_prompted_credential", { hostId, ...cred });
    }
  },

  /** Forgets a connect-time login (last tab closed or re-entering after a failure). */
  async clearPromptedCredential(hostId: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("clear_prompted_credential", { hostId });
    }
  },

  /** Registers an ephemeral Quick Connect host in backend memory (never saved to disk). */
  async registerAdhocHost(host: HostEntry): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("register_adhoc_host", { host });
    }
  },

  /** Removes an ephemeral Quick Connect host from backend memory. */
  async removeAdhocHost(hostId: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("remove_adhoc_host", { hostId });
    }
  },

  /** Moves a host into `folderId`, before `beforeHostId` (or last in that folder). */
  async moveHost(hostId: string, folderId: string, beforeHostId: string | null): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("move_host", { hostId, folderId, beforeHostId });
    }
    const cfg = loadBrowserConfig();
    cfg.hosts = moveInOrder(cfg.hosts, hostId, beforeHostId, (h) => ({ ...h, folderId }), (a, b) => a.folderId === b.folderId);
    return saveBrowserConfig(cfg);
  },

  /** Moves a folder under `parentId` (null = root), before `beforeFolderId` (or last). */
  async moveFolder(folderId: string, parentId: string | null, beforeFolderId: string | null): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("move_folder", { folderId, parentId, beforeFolderId });
    }
    const cfg = loadBrowserConfig();
    cfg.folders = moveInOrder(
      cfg.folders,
      folderId,
      beforeFolderId,
      (f) => ({ ...f, parentId }),
      (a, b) => (a.parentId || null) === (b.parentId || null)
    );
    return saveBrowserConfig(cfg);
  },

  async deleteHost(hostId: string): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("delete_host", { hostId });
    }
    const cfg = loadBrowserConfig();
    cfg.hosts = cfg.hosts.filter((h) => h.id !== hostId);
    return saveBrowserConfig(cfg);
  },

  async upsertSnippet(snippet: SnippetEntry): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("upsert_snippet", { snippet });
    }
    const cfg = loadBrowserConfig();
    const idx = cfg.snippets.findIndex((s) => s.id === snippet.id);
    if (idx >= 0) {
      cfg.snippets[idx] = snippet;
    } else {
      cfg.snippets.push(snippet);
    }
    return saveBrowserConfig(cfg);
  },

  async deleteSnippet(snippetId: string): Promise<RdpConfigFile> {
    if (isTauriRuntime()) {
      return invoke<RdpConfigFile>("delete_snippet", { snippetId });
    }
    const cfg = loadBrowserConfig();
    cfg.snippets = cfg.snippets.filter((s) => s.id !== snippetId);
    return saveBrowserConfig(cfg);
  },

  async startEmbeddedRdpSession(params: {
    sessionId: string;
    hostId: string;
    width: number;
    height: number;
    onEvent: (event: RdpStreamEvent) => void;
  }): Promise<void> {
    if (isTauriRuntime()) {
      const channel = new Channel<RdpStreamEvent>();
      channel.onmessage = (message) => {
        params.onEvent(message);
      };
      await invoke("start_embedded_rdp_session", {
        sessionId: params.sessionId,
        hostId: params.hostId,
        width: params.width,
        height: params.height,
        channel,
      });
      return;
    }

    // Browser preview simulation
    params.onEvent({
      type: "state",
      sessionId: params.sessionId,
      status: "connecting",
      message: "正在建立直連 TCP 並協商 TLS / CredSSP (已略過自簽憑證警告)...",
      width: params.width,
      height: params.height,
    });
    setTimeout(() => {
      params.onEvent({
        type: "state",
        sessionId: params.sessionId,
        status: "connected",
        message: "已連線 (CLIPRDR 雙向剪貼簿 & RDPDR 交換資料夾已掛載)",
        width: params.width,
        height: params.height,
      });
    }, 350);
  },

  async setRdpSessionVisibility(sessionId: string, visible: boolean): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("set_rdp_session_visibility", { sessionId, visible });
    }
  },

  async sendRdpInput(sessionId: string, command: RdpInputCommand): Promise<void> {
    if (isTauriRuntime()) {
      try {
        await invoke("send_rdp_input", { sessionId, command });
      } catch (err) {
        console.error("[RDP Input Error]", sessionId, command.kind, err);
      }
    }
  },

  async closeRdpSession(sessionId: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("close_rdp_session", { sessionId });
    }
  },

  async startEmbeddedSshSession(params: {
    sessionId: string;
    hostId: string;
    cols: number;
    rows: number;
    onEvent: (event: SshStreamEvent) => void;
  }): Promise<void> {
    if (isTauriRuntime()) {
      const channel = new Channel<SshStreamEvent>();
      channel.onmessage = (message) => {
        params.onEvent(message);
      };
      await invoke("start_embedded_ssh_session", {
        sessionId: params.sessionId,
        hostId: params.hostId,
        cols: params.cols,
        rows: params.rows,
        channel,
      });
      return;
    }

    // Browser preview simulation
    params.onEvent({
      type: "state",
      sessionId: params.sessionId,
      status: "connecting",
      message: "正在建立 SSH 加密通道...",
    });
    setTimeout(() => {
      params.onEvent({
        type: "state",
        sessionId: params.sessionId,
        status: "connected",
        message: "已連線至 SSH 終端機 (xterm-256color)",
      });
      params.onEvent({
        type: "data",
        sessionId: params.sessionId,
        data: "\r\n\x1b[1;32mConnected to SSH Terminal Preview (xterm-256color)\x1b[0m\r\nroot@server:~# ",
      });
    }, 250);
  },

  async sendSshInput(sessionId: string, command: SshInputCommand): Promise<void> {
    if (isTauriRuntime()) {
      try {
        await invoke("send_ssh_input", { sessionId, command });
      } catch (err) {
        console.error("[SSH Input Error]", sessionId, command.kind, err);
      }
    }
  },

  async closeSshSession(sessionId: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("close_ssh_session", { sessionId });
    }
  },

  async sftpListDir(hostId: string, remotePath: string): Promise<SftpListResponse> {
    if (isTauriRuntime()) {
      return invoke<SftpListResponse>("sftp_list_dir", { hostId, remotePath });
    }
    const base = remotePath === "." || !remotePath ? "/home/admin" : remotePath;
    return {
      canonicalPath: base,
      entries: [
        {
          name: "configs",
          path: `${base}/configs`,
          isDir: true,
          size: 4096,
          modifiedUnix: Math.floor(Date.now() / 1000) - 3600,
          permissions: "Directory",
        },
        {
          name: "docker-compose.yml",
          path: `${base}/docker-compose.yml`,
          isDir: false,
          size: 2840,
          modifiedUnix: Math.floor(Date.now() / 1000) - 1800,
          permissions: "File",
        },
        {
          name: "app-server.log",
          path: `${base}/app-server.log`,
          isDir: false,
          size: 1482910,
          modifiedUnix: Math.floor(Date.now() / 1000) - 60,
          permissions: "File",
        },
      ],
    };
  },

  async sftpUploadFile(
    hostId: string,
    localPath: string,
    remoteDir: string
  ): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("sftp_upload_file", { hostId, localPath, remoteDir });
    }
    return `${remoteDir}/uploaded-file`;
  },

  /** `avoidOverwrite` (one-click download) saves as `name (n).ext` instead of replacing a file. */
  async sftpDownloadFile(
    hostId: string,
    remoteFilePath: string,
    localDestPath: string,
    avoidOverwrite = false
  ): Promise<{ bytes: number; savedPath: string }> {
    if (isTauriRuntime()) {
      return invoke<{ bytes: number; savedPath: string }>("sftp_download_file", {
        hostId,
        remoteFilePath,
        localDestPath,
        avoidOverwrite,
      });
    }
    return { bytes: 1024, savedPath: localDestPath };
  },

  /** Recursively downloads an entire remote directory to `localDestDir`. */
  async sftpDownloadDir(
    hostId: string,
    remoteDirPath: string,
    localDestDir: string,
    avoidOverwrite = false
  ): Promise<{ bytes: number; savedPath: string }> {
    if (isTauriRuntime()) {
      return invoke<{ bytes: number; savedPath: string }>("sftp_download_dir", {
        hostId,
        remoteDirPath,
        localDestDir,
        avoidOverwrite,
      });
    }
    return { bytes: 4096, savedPath: localDestDir };
  },

  async sftpCreateDir(hostId: string, remoteDirPath: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("sftp_create_dir", { hostId, remoteDirPath });
    }
  },

  async sftpDeleteEntry(
    hostId: string,
    remotePath: string,
    isDir: boolean
  ): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("sftp_delete_entry", { hostId, remotePath, isDir });
    }
  },

  async sftpRenameEntry(
    hostId: string,
    oldPath: string,
    newPath: string
  ): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("sftp_rename_entry", { hostId, oldPath, newPath });
    }
  },

  /** Spawns a standalone native window for an undocked session. */
  async undockSessionWindow(params: {
    hostId: string;
    hostName: string;
    protocol: string;
  }): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("undock_session_window", params);
    }
    const url = `${window.location.pathname}?undockHostId=${encodeURIComponent(params.hostId)}`;
    window.open(url, "_blank", "width=1280,height=820");
    return `browser-undock-${params.hostId}`;
  },

  /** Emits an event to the main window to re-dock an undocked host back into a tab, then closes the undocked window. */
  async redockToMainWindow(hostId: string): Promise<void> {
    if (isTauriRuntime()) {
      await emit("contrix:redock-host", { hostId });
      await getCurrentWindow().close();
      return;
    }
    window.close();
  },

  /** Listens for re-dock requests from undocked windows. */
  async onRedockHost(callback: (hostId: string) => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const unlisten = await listen<{ hostId: string }>("contrix:redock-host", (event) => {
      if (event.payload?.hostId) {
        callback(event.payload.hostId);
      }
    });
    return unlisten;
  },

  /** Toggles native OS window fullscreen (or DOM Fullscreen API fallback in browser). */
  async toggleWindowFullscreen(): Promise<boolean> {
    if (isTauriRuntime()) {
      const win = getCurrentWindow();
      const current = await win.isFullscreen();
      const next = !current;
      await win.setFullscreen(next);
      return next;
    }
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
      return true;
    } else {
      await document.exitFullscreen();
      return false;
    }
  },

  async setWindowFullscreen(fullscreen: boolean): Promise<boolean> {
    if (isTauriRuntime()) {
      const win = getCurrentWindow();
      await win.setFullscreen(fullscreen);
      return fullscreen;
    }
    if (fullscreen && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else if (!fullscreen && document.fullscreenElement) {
      await document.exitFullscreen();
    }
    return fullscreen;
  },

  async isWindowFullscreen(): Promise<boolean> {
    if (isTauriRuntime()) {
      return getCurrentWindow().isFullscreen();
    }
    return Boolean(document.fullscreenElement);
  },

  async closeCurrentWindow(): Promise<void> {
    if (isTauriRuntime()) {
      await getCurrentWindow().close();
    } else {
      window.close();
    }
  },
};
