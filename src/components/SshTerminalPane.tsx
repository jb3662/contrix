import React, { useEffect, useRef, useState, useCallback } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  RefreshCw,
  Clipboard,
  Power,
  Columns,
  KeyRound,
  Edit3,
  AlertTriangle,
  Eraser,
  FolderOpen,
  ExternalLink,
  PanelTopOpen,
  Maximize,
  Minimize,
  Plus,
  Type,
  Minus,
} from "lucide-react";
import { tauriApi } from "../services/tauriBridge";
import { PROMPT_CREDENTIAL_ID, useRdpStore } from "../store/useRdpStore";
import { getTranslations } from "../i18n/translations";
import { SftpBrowserPane } from "./SftpBrowserPane";
import {
  DEFAULT_SSH_FONT_FAMILY,
  DEFAULT_SSH_FONT_SIZE,
  SSH_BG_PRESETS,
  SSH_FONT_PRESETS,
  isLightHexColor,
  type RdpTabSession,
  type SshStreamEvent,
} from "../types/rdp";
import {
  ConnectionErrorDetails,
  PaneNotice,
  ProtocolBadge,
  SnippetMenu,
  StatusDot,
  ToolbarPinButton,
  toolBtn,
  useAutoHideToolbar,
  useDismiss,
  useElementWidth,
} from "./ui";
import { describeConnectionError } from "../utils/connectionErrors";

const DARK_XTERM_THEME = {
  background: "#060911",
  foreground: "#e2e8f0",
  cursor: "#3b82f6",
  cursorAccent: "#060911",
  selectionBackground: "rgba(59, 130, 246, 0.32)",
  black: "#0f172a",
  red: "#f87171",
  green: "#34d399",
  yellow: "#fbbf24",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#f1f5f9",
  brightBlack: "#475569",
  brightRed: "#fca5a5",
  brightGreen: "#6ee7b7",
  brightYellow: "#fde68a",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#ffffff",
};

const LIGHT_XTERM_THEME = {
  background: "#ffffff",
  foreground: "#0f172a",
  cursor: "#2563eb",
  cursorAccent: "#ffffff",
  selectionBackground: "rgba(37, 99, 235, 0.22)",
  black: "#0f172a",
  red: "#dc2626",
  green: "#059669",
  yellow: "#d97706",
  blue: "#2563eb",
  magenta: "#7c3aed",
  cyan: "#0891b2",
  white: "#475569",
  brightBlack: "#64748b",
  brightRed: "#ef4444",
  brightGreen: "#10b981",
  brightYellow: "#f59e0b",
  brightBlue: "#3b82f6",
  brightMagenta: "#8b5cf6",
  brightCyan: "#06b6d4",
  brightWhite: "#020617",
};

function resolveEffectiveSshBg(currentTheme: "dark" | "light", customBg?: string): string {
  const trimmed = customBg?.trim() || "";
  if (trimmed) return trimmed;
  return currentTheme === "light" ? LIGHT_XTERM_THEME.background : DARK_XTERM_THEME.background;
}

function buildXtermTheme(currentTheme: "dark" | "light", customBg?: string) {
  const effectiveBg = resolveEffectiveSshBg(currentTheme, customBg);
  const useLightPalette = customBg?.trim()
    ? isLightHexColor(effectiveBg)
    : currentTheme === "light";
  const base = useLightPalette ? LIGHT_XTERM_THEME : DARK_XTERM_THEME;
  return {
    ...base,
    background: effectiveBg,
    cursorAccent: effectiveBg,
  };
}

type SshTypographyPatch = {
  sshFontFamily?: string;
  sshFontSize?: number;
  sshBackgroundColor?: string;
};

/**
 * Font family, size and background in one popover: set-once preferences that used to take six
 * controls of permanent toolbar space. Ctrl +/- / 0 inside the terminal still adjust the size.
 */
const TerminalAppearanceMenu: React.FC<{
  t: ReturnType<typeof getTranslations>;
  fontFamily: string;
  fontSize: number;
  background: string;
  effectiveBackground: string;
  onChange: (patch: SshTypographyPatch) => void;
  onPicked: () => void;
}> = ({ t, fontFamily, fontSize, background, effectiveBackground, onChange, onPicked }) => {
  const [open, setOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  const isPresetBg = SSH_BG_PRESETS.some((p) => p.value.toLowerCase() === background.toLowerCase());
  const selectCls =
    "w-full h-7 rounded-md border border-slate-800 bg-slate-950 px-2 text-[11px] text-slate-200 focus:border-blue-500 focus:outline-none";
  const stepBtn =
    "flex h-7 w-7 items-center justify-center rounded-md border border-slate-800 bg-slate-950 text-slate-300 hover:bg-slate-800 disabled:opacity-40";

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t.sshAppearanceTooltip}
        aria-label={t.sshAppearanceTooltip}
        className={`${toolBtn} ${open ? "bg-slate-800 !text-slate-100" : ""}`}
      >
        <Type className="w-3 h-3 text-slate-400" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t.sshAppearanceTooltip}
          className="absolute right-0 mt-1.5 w-64 rounded-lg border border-slate-700/80 bg-slate-900 p-3 space-y-3 shadow-[0_8px_24px_-6px_rgba(0,0,0,0.5)] z-30"
        >
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-slate-400">{t.sshFontFamilyLabel}</span>
            <select
              value={SSH_FONT_PRESETS.some((p) => p.value === fontFamily) ? fontFamily : SSH_FONT_PRESETS[0].value}
              onChange={(e) => {
                onChange({ sshFontFamily: e.target.value });
                onPicked();
              }}
              className={`${selectCls} font-mono`}
            >
              {SSH_FONT_PRESETS.map((preset) => (
                <option key={preset.label} value={preset.value} className="bg-slate-900 text-slate-200">
                  {preset.label}
                </option>
              ))}
            </select>
          </label>

          <div className="space-y-1">
            <span className="text-[11px] font-medium text-slate-400">{t.sshFontSizeLabel}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onChange({ sshFontSize: Math.max(9, fontSize - 1) })}
                disabled={fontSize <= 9}
                title={t.sshFontDecreaseTooltip}
                aria-label={t.sshFontDecreaseTooltip}
                className={stepBtn}
              >
                <Minus className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => onChange({ sshFontSize: DEFAULT_SSH_FONT_SIZE })}
                title={`${t.sshFontSizeLabel}: ${fontSize}px (Ctrl+0)`}
                className="h-7 flex-1 rounded-md border border-slate-800 bg-slate-950 text-[11px] font-mono text-slate-200 tabular-nums hover:bg-slate-800"
              >
                {fontSize}px
              </button>
              <button
                type="button"
                onClick={() => onChange({ sshFontSize: Math.min(28, fontSize + 1) })}
                disabled={fontSize >= 28}
                title={t.sshFontIncreaseTooltip}
                aria-label={t.sshFontIncreaseTooltip}
                className={stepBtn}
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <span className="text-[11px] font-medium text-slate-400">{t.sshBgColorLabel}</span>
            <div className="flex items-center gap-1.5">
              <label title={t.sshBgColorTooltip} className={`${stepBtn} relative cursor-default`}>
                <span
                  className="h-3.5 w-3.5 rounded-full border border-slate-500/80"
                  style={{ backgroundColor: effectiveBackground }}
                />
                <input
                  type="color"
                  value={effectiveBackground}
                  onChange={(e) => onChange({ sshBackgroundColor: e.target.value })}
                  aria-label={t.sshBgColorLabel}
                  className="sr-only"
                />
              </label>
              <select
                value={isPresetBg ? background.toLowerCase() : "__custom__"}
                onChange={(e) => {
                  if (e.target.value === "__custom__") return;
                  onChange({ sshBackgroundColor: e.target.value });
                  onPicked();
                }}
                aria-label={t.sshBgColorLabel}
                className={selectCls}
              >
                {SSH_BG_PRESETS.map((preset) => (
                  <option key={preset.label} value={preset.value} className="bg-slate-900 text-slate-200">
                    {preset.value === "" ? t.sshBgDefaultLabel : preset.label}
                  </option>
                ))}
                {!isPresetBg && (
                  <option value="__custom__" className="bg-slate-900 text-slate-200">
                    {background}
                  </option>
                )}
              </select>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

interface SshTerminalPaneProps {
  session: RdpTabSession;
  isVisible: boolean;
  isSplitMode: boolean;
}

export const SshTerminalPane: React.FC<SshTerminalPaneProps> = ({
  session,
  isVisible,
  isSplitMode,
}) => {
  const {
    config,
    updateSessionState,
    closeSession,
    duplicateSession,
    toggleSplitSession,
    undockSession,
    toggleFullscreenSession,
    setActiveModal,
    repromptCredential,
    sessions,
    activeSessionId,
    splitSessionId,
    fullscreenSessionId,
    isNativeFullscreen,
    undockedHostId,
    adhocHosts,
    setSshTypography,
  } = useRdpStore();

  const sshFontFamily =
    config?.settings.sshFontFamily?.trim() || DEFAULT_SSH_FONT_FAMILY;
  const sshFontSize = Math.min(
    28,
    Math.max(9, Number(config?.settings.sshFontSize) || DEFAULT_SSH_FONT_SIZE)
  );
  const sshBackgroundColor = config?.settings.sshBackgroundColor?.trim() || "";

  const [toolbarRef, toolbarWidth] = useElementWidth<HTMLDivElement>();
  const isSessionFullscreen =
    isNativeFullscreen || fullscreenSessionId === session.sessionId;
  const fullscreenToolbar = useAutoHideToolbar(isSessionFullscreen, toolbarRef);

  const termContainerRef = useRef<HTMLDivElement | null>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const hasStartedInitialConnectRef = useRef<boolean>(false);
  const [showSftpDrawer, setShowSftpDrawer] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dims, setDims] = useState<{ cols: number; rows: number }>({
    cols: 120,
    rows: 34,
  });

  const hostEntry =
    config?.hosts.find((h) => h.id === session.hostId) ||
    adhocHosts[session.hostId];
  /** Connect-time login hosts re-enter their login instead of opening the vault. */
  const isPromptHost = hostEntry?.credentialId === PROMPT_CREDENTIAL_ID;
  const otherSessions = sessions.filter((s) => s.sessionId !== activeSessionId);
  /** A clean remote-initiated close (e.g. `exit`) — shown neutrally, not as a failure. */
  const isEnded = session.status === "disconnected";
  const currentTheme = config?.settings.theme === "light" ? "light" : "dark";
  const t = getTranslations(config?.settings.language);
  const errorExplanation =
    session.status === "error" ? describeConnectionError(t, session.statusMessage) : null;

  const handleStreamEvent = useCallback(
    (event: SshStreamEvent) => {
      if (event.type === "state") {
        updateSessionState(session.sessionId, {
          status: event.status,
          statusMessage: event.message,
        });
      } else if (event.type === "data") {
        xtermRef.current?.write(event.data);
      }
    },
    [session.sessionId, updateSessionState]
  );

  const connectSsh = useCallback(() => {
    const term = xtermRef.current;
    const fitAddon = fitAddonRef.current;
    if (term && fitAddon) {
      try {
        fitAddon.fit();
      } catch {
        // ignore fit on hidden container
      }
    }

    const cols = term?.cols || 120;
    const rows = term?.rows || 34;
    setDims({ cols, rows });

    term?.clear();
    term?.writeln(
      `\x1b[90m[SSH] Connecting to ${session.hostAddress}:${session.port}...\x1b[0m`
    );

    updateSessionState(session.sessionId, {
      status: "connecting",
      statusMessage: `${t.sshConnectingStatus} ${session.hostAddress}:${session.port}...`,
    });

    tauriApi
      .startEmbeddedSshSession({
        sessionId: session.sessionId,
        hostId: session.hostId,
        cols,
        rows,
        onEvent: handleStreamEvent,
      })
      .catch((err: unknown) => {
        updateSessionState(session.sessionId, {
          status: "error",
          statusMessage: err instanceof Error ? err.message : String(err),
        });
      });
  }, [
    handleStreamEvent,
    session.hostAddress,
    session.hostId,
    session.port,
    session.sessionId,
    t.sshConnectingStatus,
    updateSessionState,
  ]);

  // Initialize xterm.js instance
  useEffect(() => {
    if (!termContainerRef.current) return;

    const term = new XTerm({
      cursorBlink: true,
      cursorStyle: "block",
      fontFamily: sshFontFamily,
      fontSize: sshFontSize,
      lineHeight: 1.22,
      scrollback: 5000,
      allowProposedApi: true,
      theme: buildXtermTheme(currentTheme, sshBackgroundColor),
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(termContainerRef.current);

    try {
      fitAddon.fit();
      setDims({ cols: term.cols, rows: term.rows });
    } catch {
      // ignore initial fit if hidden
    }

    // Ctrl+Alt+Home releases the keyboard back to Contrix (xterm otherwise keeps Tab etc.);
    // Ctrl+K / Ctrl+\ stay app shortcuts instead of reaching the remote shell.
    // Ctrl+= / Ctrl+- / Ctrl+0 adjust SSH terminal font size on the fly.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && e.ctrlKey && e.altKey && e.key === "Home") {
        term.blur();
        return false;
      }
      if (e.type === "keydown" && e.key === "F11") {
        return false;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.key.toLowerCase() === "k" || e.key === "\\") {
          return false;
        }
        if (e.type === "keydown" && (e.key === "=" || e.key === "+")) {
          e.preventDefault();
          const cur =
            useRdpStore.getState().config?.settings.sshFontSize ||
            DEFAULT_SSH_FONT_SIZE;
          void useRdpStore
            .getState()
            .setSshTypography({ sshFontSize: Math.min(28, cur + 1) });
          return false;
        }
        if (e.type === "keydown" && e.key === "-") {
          e.preventDefault();
          const cur =
            useRdpStore.getState().config?.settings.sshFontSize ||
            DEFAULT_SSH_FONT_SIZE;
          void useRdpStore
            .getState()
            .setSshTypography({ sshFontSize: Math.max(9, cur - 1) });
          return false;
        }
        if (e.type === "keydown" && e.key === "0") {
          e.preventDefault();
          void useRdpStore
            .getState()
            .setSshTypography({ sshFontSize: DEFAULT_SSH_FONT_SIZE });
          return false;
        }
      }
      return true;
    });

    // Forward user keystrokes directly to Rust SSH channel
    const dataDisposable = term.onData((data) => {
      tauriApi.sendSshInput(session.sessionId, {
        kind: "write",
        data,
      });
    });

    // Auto-copy selected text to clipboard
    const selectionDisposable = term.onSelectionChange(() => {
      const selected = term.getSelection();
      if (selected) {
        navigator.clipboard?.writeText(selected).catch(() => {});
      }
    });

    xtermRef.current = term;
    fitAddonRef.current = fitAddon;

    const resizeObserver = new ResizeObserver(() => {
      if (!fitAddonRef.current || !xtermRef.current) return;
      try {
        fitAddonRef.current.fit();
        const nextCols = xtermRef.current.cols;
        const nextRows = xtermRef.current.rows;
        setDims({ cols: nextCols, rows: nextRows });
        tauriApi.sendSshInput(session.sessionId, {
          kind: "resize",
          cols: nextCols,
          rows: nextRows,
        });
      } catch {
        // ignore
      }
    });

    resizeObserver.observe(termContainerRef.current);

    if (!hasStartedInitialConnectRef.current) {
      hasStartedInitialConnectRef.current = true;
      connectSsh();
    }

    return () => {
      resizeObserver.disconnect();
      dataDisposable.dispose();
      selectionDisposable.dispose();
      term.dispose();
      xtermRef.current = null;
      fitAddonRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.sessionId]);

  // Dynamically update xterm.js theme when Dark/Light mode or custom SSH background changes
  useEffect(() => {
    if (xtermRef.current) {
      xtermRef.current.options.theme = buildXtermTheme(
        currentTheme,
        sshBackgroundColor
      );
    }
  }, [currentTheme, sshBackgroundColor]);

  // Dynamically update xterm.js font family & font size and refit PTY dimensions
  useEffect(() => {
    const term = xtermRef.current;
    const fitAddon = fitAddonRef.current;
    if (!term) return;
    term.options.fontFamily = sshFontFamily;
    term.options.fontSize = sshFontSize;
    if (fitAddon) {
      try {
        fitAddon.fit();
        const nextCols = term.cols;
        const nextRows = term.rows;
        setDims({ cols: nextCols, rows: nextRows });
        tauriApi.sendSshInput(session.sessionId, {
          kind: "resize",
          cols: nextCols,
          rows: nextRows,
        });
      } catch {
        // ignore fit on hidden container
      }
    }
  }, [sshFontFamily, sshFontSize, session.sessionId]);

  // Refit terminal when tab switches to visible
  useEffect(() => {
    if (isVisible && fitAddonRef.current && xtermRef.current) {
      setTimeout(() => {
        try {
          fitAddonRef.current?.fit();
          xtermRef.current?.focus();
        } catch {
          // ignore
        }
      }, 20);
    }
  }, [isVisible]);

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        await tauriApi.sendSshInput(session.sessionId, {
          kind: "write",
          data: text,
        });
        xtermRef.current?.focus();
      }
    } catch {
      setNotice(t.cannotReadClipboard);
      setTimeout(() => setNotice(null), 2000);
    }
  };

  const handleRunSnippet = (command: string, name: string) => {
    tauriApi.sendSshInput(session.sessionId, {
      kind: "write",
      data: command.endsWith("\n") ? command : `${command}\n`,
    });
    setNotice(`${t.sentSnippetNotice}${name}`);
    setTimeout(() => setNotice(null), 2000);
    xtermRef.current?.focus();
  };

  const addressWithPort = `${session.hostAddress}:${session.port}`;
  const trimmedHostName = session.hostName.trim();
  const isNameSameAsAddress =
    trimmedHostName === session.hostAddress.trim() ||
    trimmedHostName === addressWithPort ||
    trimmedHostName.endsWith(`@${addressWithPort}`);
  const isAdhocSession = session.hostId.startsWith("adhoc-");
  const showIdentityInToolbar = isSplitMode || isSessionFullscreen || Boolean(undockedHostId);
  const showLabels = toolbarWidth >= 900;
  const showDims = toolbarWidth >= 700;

  return (
    <div
      className={`relative flex flex-col h-full w-full bg-slate-950 select-none ${
        isVisible ? "flex" : "hidden"
      }`}
    >
      {/* Single-row session toolbar. Labels follow the toolbar's own width (not the viewport), so a
          narrow split pane drops to icons instead of wrapping CJK labels onto two lines. */}
      {fullscreenToolbar.hotZone}
      <div
        ref={toolbarRef}
        {...fullscreenToolbar.toolbarHandlers}
        className={`h-9 flex items-center gap-3 border-b border-slate-800/80 bg-slate-925 px-3 text-xs shrink-0 ${fullscreenToolbar.toolbarClass}`}
      >
        <div className="flex flex-1 items-center gap-2 min-w-0">
          {showIdentityInToolbar && (
            <>
              {isSplitMode && (
                <span className="shrink-0 rounded bg-indigo-500/25 border border-indigo-400/40 px-1 text-[10px] leading-4 font-semibold text-indigo-200">
                  {session.sessionId === activeSessionId
                    ? t.splitLeftBadge
                    : t.splitRightBadge}
                </span>
              )}
              <StatusDot status={session.status} />
              <ProtocolBadge protocol="ssh" />
              <span className="font-semibold text-slate-100 truncate">
                {session.hostName}
              </span>
            </>
          )}
          {!isNameSameAsAddress && (
            <span className="min-w-0 truncate text-[11px] text-slate-400 font-mono tabular-nums">
              {addressWithPort}
            </span>
          )}
          {!showIdentityInToolbar && trimmedHostName === session.hostAddress.trim() && (
            <span className="shrink-0 text-[11px] text-slate-400 font-mono tabular-nums">
              :{session.port}
            </span>
          )}
          {isAdhocSession && (
            <span className="shrink-0 whitespace-nowrap inline-flex items-center rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              {t.quickConnectBadge}
            </span>
          )}
          {showDims && (
            <span className="shrink-0 inline-flex rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-mono text-slate-400 tabular-nums">
              {dims.cols}×{dims.rows}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Terminal input cluster */}
          <div className="flex items-center rounded-md border border-slate-800 bg-slate-900/90 p-0.5 gap-0.5">
            <TerminalAppearanceMenu
              t={t}
              fontFamily={sshFontFamily}
              fontSize={sshFontSize}
              background={sshBackgroundColor}
              effectiveBackground={resolveEffectiveSshBg(currentTheme, sshBackgroundColor)}
              onChange={(patch) => void setSshTypography(patch)}
              onPicked={() => xtermRef.current?.focus()}
            />

            <SnippetMenu
              label={t.snippetsBtn}
              header={t.sendSnippetToSshHeader}
              emptyText={t.noSnippetsYet}
              snippets={config?.snippets ?? []}
              language={config?.settings.language}
              onPick={(snip, localizedName) => handleRunSnippet(snip.command, localizedName)}
              showLabel={showLabels}
            />

            <button
              type="button"
              onClick={handlePasteClipboard}
              title={t.pasteTooltip}
              aria-label={t.pasteTooltip}
              className={toolBtn}
            >
              <Clipboard className="w-3 h-3 text-slate-400" />
              {showLabels && <span>{t.pasteBtn}</span>}
            </button>

            <button
              type="button"
              onClick={() => xtermRef.current?.clear()}
              title={t.clearTerminalTooltip}
              aria-label={t.clearTerminalTooltip}
              className={toolBtn}
            >
              <Eraser className="w-3 h-3 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => setShowSftpDrawer((prev) => !prev)}
              title={t.toggleSftpDrawerTooltip}
              aria-pressed={showSftpDrawer}
              className={`${toolBtn} font-medium ${
                showSftpDrawer ? "bg-amber-500/20 !text-amber-300" : "hover:!text-amber-300"
              }`}
            >
              <FolderOpen className="w-3 h-3 text-slate-400" />
              <span>SFTP</span>
            </button>
          </div>

          {/* Session & window cluster */}
          <div className="flex items-center rounded-md border border-slate-800 bg-slate-900/90 p-0.5 gap-0.5">
            {!undockedHostId && (
              <button
                type="button"
                onClick={(e) => duplicateSession(session.sessionId, e.shiftKey)}
                title={t.newSshTabTooltip}
                aria-label={t.newSshTabTooltip}
                className={`${toolBtn} hover:!text-blue-300`}
              >
                <Plus className="w-3 h-3 text-blue-400" />
                {showLabels && <span>{t.newSshTabBtn}</span>}
              </button>
            )}

            <button
              type="button"
              onClick={connectSsh}
              title={t.reconnectSshTooltip}
              aria-label={t.reconnectSshTooltip}
              className={toolBtn}
            >
              <RefreshCw className="w-3 h-3 text-slate-400" />
            </button>

            {otherSessions.length > 0 && !undockedHostId && (
              <button
                type="button"
                onClick={() =>
                  toggleSplitSession(
                    isSplitMode ? null : otherSessions[0].sessionId
                  )
                }
                title={isSplitMode ? t.exitSplitTooltip : t.toggleSplitTooltip}
                aria-label={isSplitMode ? t.exitSplitTooltip : t.toggleSplitTooltip}
                aria-pressed={isSplitMode}
                className={`${toolBtn} ${isSplitMode ? "bg-indigo-600/30 !text-indigo-300" : ""}`}
              >
                <Columns className="w-3 h-3" />
              </button>
            )}

            <button
              type="button"
              onClick={() => void undockSession(session.sessionId)}
              title={undockedHostId ? t.redockTooltip : t.undockTooltip}
              aria-label={undockedHostId ? t.redockTooltip : t.undockTooltip}
              className={toolBtn}
            >
              {undockedHostId ? (
                <>
                  <PanelTopOpen className="w-3 h-3 text-blue-400" />
                  {showLabels && <span>{t.redockBtn}</span>}
                </>
              ) : (
                <>
                  <ExternalLink className="w-3 h-3 text-slate-400" />
                  {showLabels && <span>{t.undockBtn}</span>}
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void toggleFullscreenSession(session.sessionId)}
              title={isSessionFullscreen ? t.exitFullscreenTooltip : t.enterFullscreenTooltip}
              aria-label={isSessionFullscreen ? t.exitFullscreenTooltip : t.enterFullscreenTooltip}
              aria-pressed={isSessionFullscreen}
              className={`${toolBtn} ${isSessionFullscreen ? "bg-blue-600/20 !text-blue-300" : ""}`}
            >
              {isSessionFullscreen ? (
                <>
                  <Minimize className="w-3 h-3" />
                  {showLabels && <span>{t.exitFullscreenBtn}</span>}
                </>
              ) : (
                <>
                  <Maximize className="w-3 h-3 text-slate-400" />
                  {showLabels && <span>{t.fullscreenBtn}</span>}
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => closeSession(session.sessionId)}
              className="shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium text-red-300 hover:bg-red-500/20 transition-colors"
            >
              {t.disconnectBtn}
            </button>

            {isSessionFullscreen && (
              <ToolbarPinButton
                pinned={fullscreenToolbar.pinned}
                onToggle={fullscreenToolbar.togglePinned}
                pinLabel={t.pinToolbarTooltip}
                unpinLabel={t.unpinToolbarTooltip}
              />
            )}
          </div>
        </div>
      </div>

      {/* Main xterm.js Container + Optional Embedded SFTP Side Drawer */}
      <div className="flex-1 flex min-h-0 divide-x divide-slate-800 overflow-hidden">
        <div
          className="relative flex-1 h-full overflow-hidden p-2 transition-colors"
          style={{
            backgroundColor: resolveEffectiveSshBg(
              currentTheme,
              sshBackgroundColor
            ),
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            handlePasteClipboard();
          }}
        >
          <div ref={termContainerRef} className="w-full h-full" />
          <PaneNotice message={notice} />

          {/* Error / Disconnected Overlay Card */}
          {(session.status === "error" || session.status === "disconnected") && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/90 backdrop-blur-sm p-6 z-20">
              <div className="max-w-lg w-full rounded-xl border border-slate-800 bg-slate-925 p-6 shadow-2xl">
                <div className="flex items-start gap-3.5 mb-4">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                      isEnded
                        ? "bg-slate-800/60 border-slate-700 text-slate-300"
                        : "bg-red-500/10 border-red-500/25 text-red-400"
                    }`}
                  >
                    {isEnded ? <Power className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold text-slate-100">
                      {isEnded ? t.sessionEndedTitle : t.sshDisconnectedTitle} {session.hostName} ({session.hostAddress}:{session.port})
                    </h3>
                    {isEnded ? (
                      <>
                        {session.statusMessage && (
                          <p className="mt-1.5 text-xs font-mono break-words select-text bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-slate-300">
                            {session.statusMessage}
                          </p>
                        )}
                        <p className="mt-3 text-xs text-slate-400 leading-relaxed">{t.sessionEndedHint}</p>
                      </>
                    ) : (
                      <ConnectionErrorDetails
                        title={errorExplanation?.title}
                        hint={errorExplanation?.hint ?? t.sshErrorHint}
                        raw={session.statusMessage}
                        detailsLabel={t.errorDetailsLabel}
                      />
                    )}
                  </div>
                </div>
                <div className="mb-5" />

                <div className="flex flex-wrap items-center justify-end gap-2">
                  {!isEnded && hostEntry && (
                    <button
                      type="button"
                      onClick={() => setActiveModal({ type: "host", host: hostEntry })}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-200 transition-colors"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-slate-400" />
                      {t.editHostSwitchSftpBtn}
                    </button>
                  )}
                  {!isEnded && (
                    <button
                      type="button"
                      onClick={() =>
                      isPromptHost
                        ? void repromptCredential(session.sessionId)
                        : setActiveModal({ type: "credentials" })
                    }
                      className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-200 transition-colors"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-slate-400" />
                      {isPromptHost ? t.reenterCredentialBtn : t.credentialsVault}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={connectSsh}
                    className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-1.5 text-xs font-medium text-white transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {isEnded ? t.reconnectBtn : t.retryConnectBtn}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {showSftpDrawer && (
          <div className="w-[420px] xl:w-[480px] shrink-0 h-full">
            <SftpBrowserPane
              session={session}
              isVisible={isVisible}
              isSplitMode={true}
              isEmbeddedDrawer={true}
              onCloseDrawer={() => setShowSftpDrawer(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
};
