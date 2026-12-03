export type AppLanguage = "zh-TW" | "en";
export type AppTheme = "dark" | "light";

export const DEFAULT_SSH_FONT_FAMILY =
  '"Cascadia Mono", "JetBrains Mono", Consolas, monospace';
export const DEFAULT_SSH_FONT_SIZE = 13;

export const SSH_FONT_PRESETS: ReadonlyArray<{ label: string; value: string }> = [
  {
    label: "Cascadia Mono",
    value: '"Cascadia Mono", "JetBrains Mono", Consolas, monospace',
  },
  {
    label: "Cascadia Code",
    value: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
  },
  {
    label: "JetBrains Mono",
    value: '"JetBrains Mono", "Cascadia Mono", Consolas, monospace',
  },
  {
    label: "Consolas",
    value: 'Consolas, "Courier New", monospace',
  },
  {
    label: "Fira Code",
    value: '"Fira Code", "Cascadia Mono", Consolas, monospace',
  },
  {
    label: "Source Code Pro",
    value: '"Source Code Pro", Consolas, monospace',
  },
  {
    label: "Courier New",
    value: '"Courier New", Courier, monospace',
  },
  {
    label: "System Monospace",
    value: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  },
];

export const SSH_BG_PRESETS: ReadonlyArray<{ label: string; value: string; preview: string }> = [
  { label: "Theme Default", value: "", preview: "#060911" },
  { label: "Pure Black", value: "#000000", preview: "#000000" },
  { label: "GitHub Dark", value: "#0d1117", preview: "#0d1117" },
  { label: "Tokyo Night", value: "#1a1b26", preview: "#1a1b26" },
  { label: "Catppuccin", value: "#1e1e2e", preview: "#1e1e2e" },
  { label: "Dracula", value: "#282a36", preview: "#282a36" },
  { label: "Solarized Dark", value: "#002b36", preview: "#002b36" },
  { label: "Phosphor Green", value: "#091912", preview: "#091912" },
  { label: "Solarized Light", value: "#fdf6e3", preview: "#fdf6e3" },
];

export function isLightHexColor(hex: string): boolean {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6;
}

export interface GlobalSettings {
  idleLockMinutes: number;
  /** Local folder for the SFTP one-click download (JSON key formerly `sharedDrivePath`). */
  sftpDownloadPath: string;
  /** Default for the clipboard toggle on newly created hosts. */
  enableClipboardByDefault: boolean;
  healthCheckIntervalSeconds: number;
  language?: AppLanguage;
  theme?: AppTheme;
  sshFontFamily?: string;
  sshFontSize?: number;
  sshBackgroundColor?: string;
}

export interface VaultHeader {
  kdf: string;
  salt: string;
  verifier: string;
}

export interface CredentialEntry {
  id: string;
  name: string;
  domain: string;
  username: string;
  encryptedPassword: string;
}

export interface FolderEntry {
  id: string;
  name: string;
  parentId: string | null;
  defaultCredentialId: string | null;
  color: string;
}

export type HostProtocol = "rdp" | "ssh" | "sftp";

export interface HostEntry {
  id: string;
  folderId: string;
  name: string;
  protocol?: HostProtocol; // defaults to 'rdp'
  host: string;
  port: number;
  credentialId: string; // "inherit", "prompt" (ask at connect time) or a credential ID
  /** Optional remembered username when `credentialId === "prompt"` (password is still typed manually at connect time). */
  defaultUsername?: string;
  /** Optional remembered domain when `credentialId === "prompt"`. */
  defaultDomain?: string;
  sshKeyPath?: string;
  /** Bidirectional clipboard (text and files) over CLIPRDR (RDP only). */
  enableClipboard: boolean;
  enableNla?: boolean;
  tags: string[];
  notes: string;
}

export interface SnippetEntry {
  id: string;
  name: string;
  command: string;
  description: string;
}

export interface RdpConfigFile {
  version: number;
  settings: GlobalSettings;
  vault: VaultHeader;
  credentials: CredentialEntry[];
  folders: FolderEntry[];
  hosts: HostEntry[];
  snippets: SnippetEntry[];
}

export interface AppBootstrapInfo {
  configPath: string;
  config: RdpConfigFile;
}

export type RdpStreamEvent =
  | {
      type: "state";
      sessionId: string;
      status: "connecting" | "connected" | "reconnecting" | "disconnected" | "error";
      message: string;
      width: number;
      height: number;
    }
  | {
      type: "frame";
      sessionId: string;
      x: number;
      y: number;
      width: number;
      height: number;
      rgbaBase64: string;
    }
  | {
      type: "clipboard";
      sessionId: string;
      /** Characters copied from the remote clipboard into the local one. */
      chars: number;
    }
  | ({ type: "clipboardFiles"; sessionId: string } & ClipboardFileTransfer);

/** Clipboard file transfer status (RDP CLIPRDR file streaming). */
export interface ClipboardFileTransfer {
  /** download = remote → local clipboard, upload = local → remote. */
  direction: "download" | "upload";
  /** offer = large remote copy waiting for the user's go-ahead. */
  state: "offer" | "progress" | "done" | "cancelled" | "error";
  fileCount: number;
  doneBytes: number;
  totalBytes: number;
  /** Current file name while transferring, or the error message. */
  detail: string | null;
}

export type RdpInputCommand =
  | { kind: "mouseMove"; x: number; y: number }
  | { kind: "mouseButton"; button: number; pressed: boolean; x: number; y: number }
  | { kind: "mouseWheel"; deltaY: number; x: number; y: number }
  | { kind: "keyScancode"; scancode: number; pressed: boolean; extended: boolean }
  | { kind: "ctrlAltDel" }
  | { kind: "autoTypeText"; text: string }
  | { kind: "syncLocalClipboard" }
  | { kind: "acceptClipboardDownload" }
  | { kind: "cancelClipboardTransfer" }
  | { kind: "requestFullFrame" }
  | { kind: "disconnect" };

export type SshStreamEvent =
  | {
      type: "state";
      sessionId: string;
      status: "connecting" | "connected" | "disconnected" | "error";
      message: string;
    }
  | {
      type: "data";
      sessionId: string;
      data: string;
    };

export type SshInputCommand =
  | { kind: "write"; data: string }
  | { kind: "resize"; cols: number; rows: number }
  | { kind: "disconnect" };

export interface SftpFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modifiedUnix: number | null;
  permissions: string;
}

export interface SftpListResponse {
  canonicalPath: string;
  entries: SftpFileEntry[];
}

export interface RdpTabSession {
  sessionId: string;
  hostId: string;
  hostName: string;
  protocol: HostProtocol;
  hostAddress: string;
  port: number;
  status: "connecting" | "connected" | "reconnecting" | "disconnected" | "error";
  statusMessage: string;
  width: number;
  height: number;
  scaleToFit: boolean;
  autoReconnectOnReboot: boolean;
  isBackgroundPaused: boolean;
}
