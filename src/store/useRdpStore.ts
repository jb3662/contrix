import { create } from "zustand";
import { tauriApi } from "../services/tauriBridge";
import { getTranslations } from "../i18n/translations";
import type {
  AppLanguage,
  AppTheme,
  FolderEntry,
  GlobalSettings,
  HostEntry,
  HostProtocol,
  RdpConfigFile,
  RdpTabSession,
  SnippetEntry,
} from "../types/rdp";

interface RdpStoreState {
  isLoading: boolean;
  configPath: string;
  config: RdpConfigFile | null;

  // Workspace tabs & split panes
  sessions: RdpTabSession[];
  activeSessionId: string | null;
  splitSessionId: string | null; // Side-by-side split pane session ID (when split view is currently visible)
  /** Paired [leftSessionId, rightSessionId] that belong to a Side-by-Side Split View. */
  splitPair: [string, string] | null;
  /** Which side of a side-by-side split has focus ("left" = activeSessionId, "right" = splitSessionId). */
  focusedSplitPane: "left" | "right";
  /** Session ID currently occupying the entire window in Fullscreen mode (hides header, sidebar, tabs). */
  fullscreenSessionId: string | null;
  /** True when the OS window itself is in native fullscreen mode. */
  isNativeFullscreen: boolean;
  /** When non-null, this window is an undocked standalone window dedicated to a single host. */
  undockedHostId: string | null;

  // UI filters & modals
  searchQuery: string;
  selectedFolderId: string | null;
  isCommandPaletteOpen: boolean;
  activeModal:
    | null
    | {
        type: "host";
        host?: HostEntry;
        defaultFolderId?: string;
        isDuplicate?: boolean;
      }
    | { type: "folder"; folder?: FolderEntry; defaultParentId?: string | null }
    | { type: "credentials" }
    | { type: "snippets" }
    | { type: "settings" }
    | { type: "credentialPrompt"; host: HostEntry; openInSplit: boolean }
    | {
        type: "quickConnect";
        initialAddress?: string;
        initialProtocol?: HostProtocol;
      };

  /** Hosts (`credentialId: "prompt"`) whose connect-time login is cached in the backend this run. */
  promptedHostIds: Record<string, true>;
  /** Ephemeral Quick Connect hosts kept in memory for this run only (keyed by host ID). */
  adhocHosts: Record<string, HostEntry>;

  // Actions
  bootstrap: () => Promise<void>;
  switchConfigPath: (newPath: string) => Promise<void>;

  setSearchQuery: (q: string) => void;
  setSelectedFolderId: (id: string | null) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setActiveModal: (modal: RdpStoreState["activeModal"]) => void;

  // CRUD actions
  saveSettings: (settings: GlobalSettings) => Promise<void>;
  setLanguage: (language: AppLanguage) => Promise<void>;
  setTheme: (theme: AppTheme) => Promise<void>;
  toggleLanguage: () => Promise<void>;
  toggleTheme: () => Promise<void>;
  setSshTypography: (patch: {
    sshFontFamily?: string;
    sshFontSize?: number;
    sshBackgroundColor?: string;
  }) => Promise<void>;
  saveHost: (host: HostEntry) => Promise<void>;
  removeHost: (hostId: string) => Promise<void>;
  saveFolder: (folder: FolderEntry) => Promise<void>;
  /** Moves a host into `folderId`, before `beforeHostId` (null = last in that folder). */
  moveHost: (hostId: string, folderId: string, beforeHostId: string | null) => Promise<void>;
  /** Moves a folder under `parentId` (null = root), before `beforeFolderId` (null = last). */
  moveFolder: (folderId: string, parentId: string | null, beforeFolderId: string | null) => Promise<void>;
  removeFolder: (folderId: string) => Promise<void>;
  saveCredential: (params: {
    id?: string;
    name: string;
    domain: string;
    username: string;
    plaintextPassword?: string;
  }) => Promise<void>;
  removeCredential: (credentialId: string) => Promise<void>;
  saveSnippet: (snippet: SnippetEntry) => Promise<void>;
  removeSnippet: (snippetId: string) => Promise<void>;

  // Embedded RDP Session actions
  /** Always starts a new session (internal; UI entry points should use `openHost`). */
  connectHost: (host: HostEntry, openInSplit?: boolean) => void;
  /**
   * The one "open this host" rule used by every entry point (sidebar, palette, welcome list):
   * focus the host's existing session if there is one, otherwise connect.
   * `forceNew` opens another session anyway; `split` targets the side-by-side pane.
   */
  openHost: (host: HostEntry, opts?: { split?: boolean; forceNew?: boolean }) => void;
  /** Opens another concurrent session to the same host as `sessionId` (primarily for SSH multi-shell workflows). */
  duplicateSession: (sessionId: string, openInSplit?: boolean) => void;
  /** Most-recently opened host IDs (newest first), persisted per machine. */
  recentHostIds: string[];
  activateSession: (sessionId: string) => void;
  reorderSession: (
    fromSessionId: string,
    targetSessionId: string,
    position: "before" | "after"
  ) => void;
  toggleSplitSession: (sessionId: string | null) => void;
  setFocusedSplitPane: (pane: "left" | "right") => void;
  swapSplitSessions: () => void;
  /** Undocks a session tab into its own standalone native window (or re-docks if currently undocked). */
  undockSession: (sessionId: string) => Promise<void>;
  /** Docks an undocked window back into the main Contrix window as a tab. */
  redockCurrentWindow: () => Promise<void>;
  /** Toggles fullscreen mode for a specific session (or the whole window). */
  toggleFullscreenSession: (sessionId?: string | null) => Promise<void>;
  /** Exits fullscreen mode. */
  exitFullscreen: () => Promise<void>;
  updateSessionState: (
    sessionId: string,
    patch: Partial<RdpTabSession>
  ) => void;
  closeSession: (sessionId: string) => void;

  /** Caches the login typed in the connect-time dialog (`null` = skip, RDP logon screen) and connects. */
  submitPromptedCredential: (
    host: HostEntry,
    cred: { domain: string; username: string; password: string } | null,
    openInSplit: boolean,
    rememberUsername?: boolean
  ) => Promise<void>;
  /** Drops the cached login of a failed session's host, closes the tab and asks again. */
  repromptCredential: (sessionId: string) => Promise<void>;
  /** Launches an ephemeral Quick Connect session without saving to `rdp-config.json`. */
  startQuickConnect: (params: {
    protocol: HostProtocol;
    host: string;
    port: number;
    name?: string;
    credentialMode: "inline" | "vault" | "skip";
    vaultCredentialId?: string;
    domain?: string;
    username?: string;
    password?: string;
    sshKeyPath?: string;
    enableNla?: boolean;
    enableClipboard?: boolean;
    openInSplit?: boolean;
  }) => Promise<void>;
}

export const PROMPT_CREDENTIAL_ID = "prompt";

const RECENT_HOSTS_KEY = "contrix.recentHosts";
const MAX_RECENT_HOSTS = 8;

function getInitialUndockedHostId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get("undockHostId");
  } catch {
    return null;
  }
}

function loadRecentHostIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_HOSTS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function saveRecentHostIds(ids: string[]) {
  try {
    localStorage.setItem(RECENT_HOSTS_KEY, JSON.stringify(ids));
  } catch {
    // Storage unavailable (private mode / blocked): recents just won't persist.
  }
}

export const useRdpStore = create<RdpStoreState>((set, get) => ({
  isLoading: true,
  configPath: "",
  config: null,

  sessions: [],
  activeSessionId: null,
  splitSessionId: null,
  splitPair: null,
  focusedSplitPane: "left",
  fullscreenSessionId: null,
  isNativeFullscreen: false,
  undockedHostId: getInitialUndockedHostId(),

  searchQuery: "",
  selectedFolderId: null,
  isCommandPaletteOpen: false,
  activeModal: null,
  promptedHostIds: {},
  adhocHosts: {},
  recentHostIds: loadRecentHostIds(),

  bootstrap: async () => {
    set({ isLoading: true });
    const info = await tauriApi.getBootstrapInfo();
    const initialTheme = info.config?.settings?.theme === "light" ? "light" : "dark";
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", initialTheme);
      document.body.setAttribute("data-theme", initialTheme);
    }
    set({
      isLoading: false,
      configPath: info.configPath,
      config: info.config,
    });

    // If this window was spawned as an undocked standalone session window, auto-connect to that host
    const undockId = get().undockedHostId;
    if (undockId && info.config && get().sessions.length === 0) {
      const targetHost = info.config.hosts.find((h) => h.id === undockId);
      if (targetHost) {
        get().connectHost(targetHost, false);
      }
    }
  },

  switchConfigPath: async (newPath: string) => {
    const info = await tauriApi.switchPortableConfigPath(newPath);
    set({
      configPath: info.configPath,
      config: info.config,
    });
  },

  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSelectedFolderId: (selectedFolderId) => set({ selectedFolderId }),
  setCommandPaletteOpen: (isCommandPaletteOpen) => set({ isCommandPaletteOpen }),
  setActiveModal: (activeModal) => set({ activeModal }),

  saveSettings: async (settings) => {
    const nextTheme = settings.theme === "light" ? "light" : "dark";
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", nextTheme);
      document.body.setAttribute("data-theme", nextTheme);
    }
    const current = get().config;
    if (current) {
      set({
        config: {
          ...current,
          settings,
        },
      });
    }
    try {
      const config = await tauriApi.updateGlobalSettings(settings);
      set({ config });
    } catch (err) {
      console.error("[saveSettings error]", err);
    }
  },

  setLanguage: async (language) => {
    const current = get().config;
    if (!current) return;
    const nextSettings = {
      ...current.settings,
      language,
    };
    set({
      config: {
        ...current,
        settings: nextSettings,
      },
    });
    try {
      const config = await tauriApi.updateGlobalSettings(nextSettings);
      set({ config });
    } catch (err) {
      console.error("[setLanguage error]", err);
    }
  },

  setTheme: async (theme) => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", theme);
      document.body.setAttribute("data-theme", theme);
    }
    const current = get().config;
    if (!current) return;
    const nextSettings = {
      ...current.settings,
      theme,
    };
    set({
      config: {
        ...current,
        settings: nextSettings,
      },
    });
    try {
      const config = await tauriApi.updateGlobalSettings(nextSettings);
      set({ config });
    } catch (err) {
      console.error("[setTheme error]", err);
    }
  },

  toggleLanguage: async () => {
    const current = get().config;
    if (!current) return;
    const nextLang: AppLanguage =
      current.settings.language === "en" ? "zh-TW" : "en";
    await get().setLanguage(nextLang);
  },

  toggleTheme: async () => {
    const current = get().config;
    if (!current) return;
    const nextTheme: AppTheme =
      current.settings.theme === "light" ? "dark" : "light";
    await get().setTheme(nextTheme);
  },

  setSshTypography: async (patch) => {
    const current = get().config;
    if (!current) return;
    const clampedSize =
      typeof patch.sshFontSize === "number"
        ? Math.min(28, Math.max(9, Math.round(patch.sshFontSize)))
        : current.settings.sshFontSize ?? 13;
    const nextSettings: GlobalSettings = {
      ...current.settings,
      sshFontFamily: patch.sshFontFamily ?? current.settings.sshFontFamily,
      sshFontSize: clampedSize,
      sshBackgroundColor:
        patch.sshBackgroundColor !== undefined
          ? patch.sshBackgroundColor
          : current.settings.sshBackgroundColor,
    };
    set({
      config: {
        ...current,
        settings: nextSettings,
      },
    });
    try {
      const config = await tauriApi.updateGlobalSettings(nextSettings);
      set({ config });
    } catch (err) {
      console.error("[setSshTypography error]", err);
    }
  },

  saveHost: async (host) => {
    const config = await tauriApi.upsertHost(host);
    set({ config });
  },

  removeHost: async (hostId) => {
    const config = await tauriApi.deleteHost(hostId);
    set({ config });
  },

  saveFolder: async (folder) => {
    const config = await tauriApi.upsertFolder(folder);
    set({ config });
  },

  moveHost: async (hostId, folderId, beforeHostId) => {
    const config = await tauriApi.moveHost(hostId, folderId, beforeHostId);
    set({ config });
  },

  moveFolder: async (folderId, parentId, beforeFolderId) => {
    const config = await tauriApi.moveFolder(folderId, parentId, beforeFolderId);
    set({ config });
  },

  removeFolder: async (folderId) => {
    const config = await tauriApi.deleteFolder(folderId);
    set({ config });
  },

  saveCredential: async (params) => {
    const config = await tauriApi.upsertCredential(params);
    set({ config });
  },

  removeCredential: async (credentialId) => {
    const config = await tauriApi.deleteCredential(credentialId);
    set({ config });
  },

  saveSnippet: async (snippet) => {
    const config = await tauriApi.upsertSnippet(snippet);
    set({ config });
  },

  removeSnippet: async (snippetId) => {
    const config = await tauriApi.deleteSnippet(snippetId);
    set({ config });
  },

  connectHost: (host, openInSplit = false) => {
    const { sessions, activeSessionId, splitSessionId, promptedHostIds } = get();
    // "Ask at connect time" hosts: collect the login first (reused for this run until all tabs close).
    if (host.credentialId === PROMPT_CREDENTIAL_ID && !promptedHostIds[host.id]) {
      set({ activeModal: { type: "credentialPrompt", host, openInSplit } });
      return;
    }
    const protocol =
      host.protocol === "ssh"
        ? "ssh"
        : host.protocol === "sftp"
        ? "sftp"
        : "rdp";
    const sessionId = `${protocol}-${host.id}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;
    const sameHostSessions = sessions.filter((s) => s.hostId === host.id);
    let displayHostName = host.name;
    if (sameHostSessions.length > 0) {
      const usedNames = new Set(sameHostSessions.map((s) => s.hostName));
      let n = 2;
      while (usedNames.has(`${host.name} #${n}`)) {
        n++;
      }
      displayHostName = `${host.name} #${n}`;
    }
    const newSession: RdpTabSession = {
      sessionId,
      hostId: host.id,
      hostName: displayHostName,
      protocol,
      hostAddress: host.host,
      port: host.port,
      status: "connecting",
      statusMessage: `${getTranslations(get().config?.settings.language).connectingStatusPrefix} ${host.host}:${host.port}...`,
      width: 1280,
      height: 800,
      scaleToFit: true,
      autoReconnectOnReboot: true,
      isBackgroundPaused: false,
    };

    const nextActiveId = openInSplit && activeSessionId ? activeSessionId : sessionId;
    const nextSplitId = openInSplit && activeSessionId ? sessionId : null;
    const nextSplitPair: [string, string] | null =
      openInSplit && activeSessionId
        ? [activeSessionId, sessionId]
        : get().splitPair;

    const updatedSessions = [...sessions, newSession].map((s) => {
      const visible = s.sessionId === nextActiveId || s.sessionId === nextSplitId;
      if (s.protocol === "rdp") {
        tauriApi.setRdpSessionVisibility(s.sessionId, visible);
      }
      return {
        ...s,
        isBackgroundPaused: !visible,
      };
    });

    const isAdhoc = host.id.startsWith("adhoc-");
    const recentHostIds = isAdhoc
      ? get().recentHostIds
      : [host.id, ...get().recentHostIds.filter((id) => id !== host.id)].slice(
          0,
          MAX_RECENT_HOSTS
        );
    if (!isAdhoc) {
      saveRecentHostIds(recentHostIds);
    }

    set({
      sessions: updatedSessions,
      activeSessionId: nextActiveId,
      splitSessionId: nextSplitId,
      splitPair: nextSplitPair,
      focusedSplitPane: openInSplit && nextSplitId ? "right" : "left",
      recentHostIds,
    });
  },

  openHost: (host, opts = {}) => {
    const { sessions, activeSessionId } = get();
    const existing = sessions.find((s) => s.hostId === host.id);
    if (!existing || opts.forceNew) {
      get().connectHost(host, Boolean(opts.split));
      return;
    }
    if (opts.split) {
      if (existing.sessionId === activeSessionId) {
        if (host.protocol === "ssh") {
          // For SSH, clicking "Open in Split" on the currently active SSH host opens a 2nd shell to that host on the right
          const secondExisting = sessions.find(
            (s) => s.hostId === host.id && s.sessionId !== activeSessionId
          );
          if (secondExisting) {
            get().toggleSplitSession(secondExisting.sessionId);
          } else {
            get().connectHost(host, true);
          }
          return;
        }
        const other = sessions.find((s) => s.sessionId !== existing.sessionId);
        if (other) {
          const pair: [string, string] = [other.sessionId, existing.sessionId];
          set({
            activeSessionId: pair[0],
            splitSessionId: pair[1],
            splitPair: pair,
            focusedSplitPane: "right",
          });
        }
        return;
      }
      get().toggleSplitSession(existing.sessionId);
      return;
    }
    get().activateSession(existing.sessionId);
  },

  duplicateSession: (sessionId, openInSplit = false) => {
    const { sessions, config, adhocHosts } = get();
    const target = sessions.find((s) => s.sessionId === sessionId);
    if (!target) return;
    const host =
      config?.hosts.find((h) => h.id === target.hostId) ||
      adhocHosts[target.hostId];
    if (!host) return;
    get().connectHost(host, openInSplit);
  },

  activateSession: (sessionId) => {
    const { sessions, splitPair } = get();
    const isInPair =
      splitPair !== null &&
      (sessionId === splitPair[0] || sessionId === splitPair[1]);

    const nextActiveId = isInPair && splitPair ? splitPair[0] : sessionId;
    const nextSplitId = isInPair && splitPair ? splitPair[1] : null;
    const nextFocus: "left" | "right" =
      isInPair && splitPair && sessionId === splitPair[1] ? "right" : "left";

    const updated = sessions.map((s) => {
      const visible = s.sessionId === nextActiveId || s.sessionId === nextSplitId;
      if (s.protocol === "rdp") {
        tauriApi.setRdpSessionVisibility(s.sessionId, visible);
      }
      return {
        ...s,
        isBackgroundPaused: !visible,
      };
    });
    set({
      sessions: updated,
      activeSessionId: nextActiveId,
      splitSessionId: nextSplitId,
      focusedSplitPane: nextFocus,
    });
  },

  reorderSession: (fromSessionId, targetSessionId, position) => {
    if (fromSessionId === targetSessionId) return;
    const { sessions } = get();
    const fromIdx = sessions.findIndex((s) => s.sessionId === fromSessionId);
    const targetIdx = sessions.findIndex((s) => s.sessionId === targetSessionId);
    if (fromIdx < 0 || targetIdx < 0) return;

    const moving = sessions[fromIdx];
    const withoutMoving = sessions.filter((s) => s.sessionId !== fromSessionId);
    const newTargetIdx = withoutMoving.findIndex(
      (s) => s.sessionId === targetSessionId
    );
    const insertIdx = position === "before" ? newTargetIdx : newTargetIdx + 1;
    const reordered = [
      ...withoutMoving.slice(0, insertIdx),
      moving,
      ...withoutMoving.slice(insertIdx),
    ];
    set({ sessions: reordered });
  },

  toggleSplitSession: (targetSessionId) => {
    const { sessions, activeSessionId, splitSessionId, splitPair } = get();
    let nextActive = activeSessionId;
    let nextSplit: string | null = null;
    let nextPair: [string, string] | null = splitPair;

    if (targetSessionId === null) {
      nextSplit = null;
      nextPair = null;
    } else if (
      splitSessionId &&
      (targetSessionId === splitSessionId || targetSessionId === activeSessionId)
    ) {
      nextSplit = null;
      nextPair = null;
    } else if (targetSessionId === activeSessionId) {
      const candidate =
        sessions.find((s) => s.sessionId !== activeSessionId)?.sessionId || null;
      if (activeSessionId && candidate) {
        nextActive = activeSessionId;
        nextSplit = candidate;
        nextPair = [activeSessionId, candidate];
      }
    } else if (activeSessionId) {
      nextActive = activeSessionId;
      nextSplit = targetSessionId;
      nextPair = [activeSessionId, targetSessionId];
    }

    const updated = sessions.map((s) => {
      const visible = s.sessionId === nextActive || s.sessionId === nextSplit;
      if (s.protocol === "rdp") {
        tauriApi.setRdpSessionVisibility(s.sessionId, visible);
      }
      return {
        ...s,
        isBackgroundPaused: !visible,
      };
    });
    set({
      sessions: updated,
      activeSessionId: nextActive,
      splitSessionId: nextSplit,
      splitPair: nextPair,
      focusedSplitPane: nextSplit ? "right" : "left",
    });
  },

  setFocusedSplitPane: (focusedSplitPane) => set({ focusedSplitPane }),

  swapSplitSessions: () => {
    const { activeSessionId, splitSessionId, focusedSplitPane } = get();
    if (!activeSessionId || !splitSessionId || activeSessionId === splitSessionId) {
      return;
    }
    set({
      activeSessionId: splitSessionId,
      splitSessionId: activeSessionId,
      splitPair: [splitSessionId, activeSessionId],
      focusedSplitPane: focusedSplitPane === "left" ? "right" : "left",
    });
  },

  undockSession: async (sessionId) => {
    const { sessions, undockedHostId } = get();
    if (undockedHostId) {
      await get().redockCurrentWindow();
      return;
    }
    const target = sessions.find((s) => s.sessionId === sessionId);
    if (!target) return;
    await tauriApi.undockSessionWindow({
      hostId: target.hostId,
      hostName: target.hostName,
      protocol: target.protocol,
    });
    get().closeSession(sessionId);
  },

  redockCurrentWindow: async () => {
    const { undockedHostId, sessions } = get();
    if (!undockedHostId) return;
    for (const s of sessions) {
      if (s.protocol === "ssh") {
        void tauriApi.closeSshSession(s.sessionId);
      } else if (s.protocol === "rdp") {
        void tauriApi.closeRdpSession(s.sessionId);
      }
    }
    await tauriApi.redockToMainWindow(undockedHostId);
  },

  toggleFullscreenSession: async (sessionId) => {
    const { fullscreenSessionId, activeSessionId, isNativeFullscreen } = get();
    const targetId = sessionId ?? activeSessionId;
    const entering = !isNativeFullscreen && !fullscreenSessionId;
    try {
      const nextNative = await tauriApi.setWindowFullscreen(entering);
      set({
        isNativeFullscreen: nextNative,
        fullscreenSessionId: nextNative ? targetId : null,
      });
    } catch (err) {
      console.error("[toggleFullscreenSession error]", err);
      set({
        isNativeFullscreen: entering,
        fullscreenSessionId: entering ? targetId : null,
      });
    }
  },

  exitFullscreen: async () => {
    try {
      await tauriApi.setWindowFullscreen(false);
    } catch {
      // ignore
    }
    set({
      isNativeFullscreen: false,
      fullscreenSessionId: null,
    });
  },

  updateSessionState: (sessionId, patch) => {
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.sessionId === sessionId ? { ...s, ...patch } : s
      ),
    }));
  },

  closeSession: (sessionId) => {
    const { sessions, activeSessionId, splitSessionId, fullscreenSessionId, undockedHostId } = get();
    const target = sessions.find((s) => s.sessionId === sessionId);
    if (target?.protocol === "ssh") {
      tauriApi.closeSshSession(sessionId);
    } else if (target?.protocol === "rdp") {
      tauriApi.closeRdpSession(sessionId);
    }
    const remaining = sessions.filter((s) => s.sessionId !== sessionId);
    let nextActive = activeSessionId;
    let nextSplit = splitSessionId === sessionId ? null : splitSessionId;

    if (activeSessionId === sessionId) {
      if (nextSplit) {
        nextActive = nextSplit;
        nextSplit = null;
      } else {
        nextActive = remaining[remaining.length - 1]?.sessionId || null;
      }
    }
    if (nextSplit === nextActive) {
      nextSplit = null;
    }
    const currentPair = get().splitPair;
    const nextPair =
      currentPair &&
      (currentPair[0] === sessionId || currentPair[1] === sessionId)
        ? null
        : currentPair;
    const nextFullscreen = fullscreenSessionId === sessionId ? null : fullscreenSessionId;

    if (fullscreenSessionId === sessionId) {
      void tauriApi.setWindowFullscreen(false);
    }

    const updated = remaining.map((s) => {
      const visible = s.sessionId === nextActive || s.sessionId === nextSplit;
      if (s.protocol === "rdp") {
        tauriApi.setRdpSessionVisibility(s.sessionId, visible);
      }
      return {
        ...s,
        isBackgroundPaused: !visible,
      };
    });

    set({
      sessions: updated,
      activeSessionId: nextActive,
      splitSessionId: nextSplit,
      splitPair: nextPair,
      fullscreenSessionId: nextFullscreen,
      isNativeFullscreen: nextFullscreen ? get().isNativeFullscreen : false,
    });

    // If this is an undocked standalone window and its session was closed, close the native window
    if (undockedHostId && updated.length === 0) {
      void tauriApi.closeCurrentWindow();
      return;
    }

    // Last tab of a connect-time or ad-hoc Quick Connect host closed: forget its login & adhoc entry.
    if (target && !updated.some((s) => s.hostId === target.hostId)) {
      if (get().promptedHostIds[target.hostId]) {
        void tauriApi.clearPromptedCredential(target.hostId);
        set((state) => {
          const next = { ...state.promptedHostIds };
          delete next[target.hostId];
          return { promptedHostIds: next };
        });
      }
      if (get().adhocHosts[target.hostId]) {
        void tauriApi.removeAdhocHost(target.hostId);
        set((state) => {
          const next = { ...state.adhocHosts };
          delete next[target.hostId];
          return { adhocHosts: next };
        });
      }
    }
  },

  submitPromptedCredential: async (host, cred, openInSplit, rememberUsername) => {
    await tauriApi.setPromptedCredential(host.id, cred ?? { domain: "", username: "", password: "" });
    let nextHost = host;
    if (cred && !host.id.startsWith("adhoc-") && rememberUsername !== undefined) {
      const nextDefaultUsername = rememberUsername ? cred.username.trim() : "";
      const nextDefaultDomain = rememberUsername ? cred.domain.trim() : "";
      if (
        (host.defaultUsername || "") !== nextDefaultUsername ||
        (host.defaultDomain || "") !== nextDefaultDomain
      ) {
        nextHost = {
          ...host,
          defaultUsername: nextDefaultUsername,
          defaultDomain: nextDefaultDomain,
        };
        await get().saveHost(nextHost);
      }
    }
    set((state) => ({
      activeModal: null,
      promptedHostIds: { ...state.promptedHostIds, [host.id]: true },
    }));
    get().connectHost(nextHost, openInSplit);
  },

  repromptCredential: async (sessionId) => {
    const { sessions, config, adhocHosts } = get();
    const session = sessions.find((s) => s.sessionId === sessionId);
    const host =
      config?.hosts.find((h) => h.id === session?.hostId) ||
      (session ? adhocHosts[session.hostId] : undefined);
    if (!session || !host) return;
    await tauriApi.clearPromptedCredential(host.id);
    set((state) => {
      const next = { ...state.promptedHostIds };
      delete next[host.id];
      return { promptedHostIds: next };
    });
    get().closeSession(sessionId);
    set({ activeModal: { type: "credentialPrompt", host, openInSplit: false } });
  },

  startQuickConnect: async (params) => {
    const { config } = get();
    const hostId = `adhoc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const defaultPort = params.protocol === "rdp" ? 3389 : 22;
    const port = Number(params.port) || defaultPort;
    const cleanHost = params.host.trim();
    const displayName = params.name?.trim() || `${cleanHost}:${port}`;

    const usePromptCred =
      params.credentialMode === "inline" || params.credentialMode === "skip";
    const credentialId = usePromptCred
      ? PROMPT_CREDENTIAL_ID
      : params.vaultCredentialId || PROMPT_CREDENTIAL_ID;

    const adhocHost: HostEntry = {
      id: hostId,
      folderId: config?.folders[0]?.id || "folder-prod",
      name: displayName,
      protocol: params.protocol,
      host: cleanHost,
      port,
      credentialId,
      sshKeyPath: params.sshKeyPath?.trim() || "",
      enableClipboard: params.enableClipboard ?? true,
      enableNla: params.enableNla ?? true,
      tags: ["QuickConnect"],
      notes: "",
    };

    await tauriApi.registerAdhocHost(adhocHost);

    if (usePromptCred) {
      await tauriApi.setPromptedCredential(hostId, {
        domain: params.credentialMode === "inline" ? params.domain?.trim() || "" : "",
        username: params.credentialMode === "inline" ? params.username?.trim() || "" : "",
        password: params.credentialMode === "inline" ? params.password || "" : "",
      });
    }

    set((state) => ({
      activeModal: null,
      adhocHosts: { ...state.adhocHosts, [hostId]: adhocHost },
      promptedHostIds: usePromptCred
        ? { ...state.promptedHostIds, [hostId]: true }
        : state.promptedHostIds,
    }));

    get().connectHost(adhocHost, Boolean(params.openInSplit));
  },
}));
