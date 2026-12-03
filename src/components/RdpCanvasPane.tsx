import React, { useEffect, useRef, useState, useCallback } from "react";
import {
  Maximize2,
  RefreshCw,
  ShieldAlert,
  Columns,
  EyeOff,
  Power,
  RotateCcw,
  X,
  Loader2,
  AlertTriangle,
  KeyRound,
  Edit3,
  ExternalLink,
  PanelTopOpen,
  Maximize,
  Minimize,
  Download,
  Upload,
  CheckCircle2,
} from "lucide-react";
import { tauriApi } from "../services/tauriBridge";
import { PROMPT_CREDENTIAL_ID, useRdpStore } from "../store/useRdpStore";
import { getTranslations } from "../i18n/translations";
import { mapKeyCodeToXtScancode } from "../utils/scancodes";
import type { ClipboardFileTransfer, RdpStreamEvent, RdpTabSession } from "../types/rdp";
import { formatBytes } from "../utils/format";
import { ConnectionErrorDetails, PaneNotice, ProtocolBadge, SnippetMenu, StatusDot, ToolbarPinButton, useAutoHideToolbar, useElementWidth } from "./ui";
import { describeConnectionError } from "../utils/connectionErrors";

/**
 * Clipboard file transfer card (bottom-right of the desktop). Large remote copies are offered
 * first; running downloads can be cancelled; finished or idle cards hide themselves.
 */
const ClipboardTransferCard: React.FC<{
  t: ReturnType<typeof getTranslations>;
  transfer: ClipboardFileTransfer;
  onAccept: () => void;
  onCancel: () => void;
  onDismiss: () => void;
}> = ({ t, transfer, onAccept, onCancel, onDismiss }) => {
  const { direction, state, fileCount, doneBytes, totalBytes, detail } = transfer;
  const isDownload = direction === "download";

  // Done: hide after 4s. Error: after 10s. Upload progress: the remote pulls bytes on its own
  // schedule (and may stop if the user cancels the paste there), so hide after 10s of silence.
  useEffect(() => {
    const delay = state === "done" ? 4000 : state === "error" ? 10000 : !isDownload && state === "progress" ? 10000 : 0;
    if (!delay) return;
    const id = window.setTimeout(onDismiss, delay);
    return () => window.clearTimeout(id);
  }, [transfer, state, isDownload, onDismiss]);

  const title =
    state === "offer"
      ? t.clipFilesOfferTitle
      : state === "error"
      ? t.clipFilesFailed
      : state === "done"
      ? isDownload
        ? t.clipFilesDownloaded
        : t.clipFilesUploaded
      : isDownload
      ? t.clipFilesDownloading
      : t.clipFilesUploading;
  const Icon = state === "error" ? AlertTriangle : state === "done" ? CheckCircle2 : isDownload ? Download : Upload;
  const pct = totalBytes > 0 ? Math.min(100, Math.round((doneBytes / totalBytes) * 100)) : 0;
  // Only a running download or a pending offer can be stopped from this side.
  const cancellable = isDownload && (state === "progress" || state === "offer");

  return (
    <div
      role={state === "error" ? "alert" : "status"}
      aria-live={state === "error" ? "assertive" : "polite"}
      className="absolute bottom-3 right-3 z-30 w-72 rounded-lg border border-slate-700/80 bg-slate-900 p-3 shadow-[0_8px_24px_-6px_rgba(0,0,0,0.5)]"
    >
      <div className="flex items-start gap-2">
        <Icon
          className={`mt-px w-3.5 h-3.5 shrink-0 ${state === "error" ? "text-red-400" : "text-blue-400"}`}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-slate-100">{title}</p>
          <p className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-400">
            {fileCount} {t.clipFilesUnit} ·{" "}
            {state === "progress" ? `${formatBytes(doneBytes)} / ${formatBytes(totalBytes)}` : formatBytes(totalBytes)}
          </p>
        </div>
        <button
          type="button"
          onClick={cancellable ? onCancel : onDismiss}
          title={cancellable ? t.cancelBtn : t.closeBtn}
          aria-label={cancellable ? t.cancelBtn : t.closeBtn}
          className="-mr-1 -mt-1 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="w-3 h-3" />
        </button>
      </div>

      {state === "progress" && (
        <>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-800">
            <div className="h-full rounded-full bg-blue-500 transition-[width] duration-200" style={{ width: `${pct}%` }} />
          </div>
          {detail && <p className="mt-1.5 truncate text-[11px] font-mono text-slate-400">{detail}</p>}
        </>
      )}

      {state === "error" && detail && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-slate-300 break-words">{detail}</p>
      )}

      {state === "offer" && (
        <>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">{t.clipFilesOfferHint}</p>
          <div className="mt-2.5 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={onCancel}
              className="h-7 rounded-md px-2.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-slate-100"
            >
              {t.clipFilesSkipBtn}
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="h-7 rounded-md bg-blue-600 px-2.5 text-xs font-medium text-white hover:bg-blue-500"
            >
              {t.clipFilesDownloadBtn}
            </button>
          </div>
        </>
      )}
    </div>
  );
};

/** Contrix's own shortcuts (Ctrl+K palette, Ctrl+\ sidebar, F11 fullscreen) stay with the app, not the remote. */
const isAppShortcut = (e: React.KeyboardEvent) =>
  e.key === "F11" ||
  ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === "k" || e.key === "\\"));

interface RdpCanvasPaneProps {
  session: RdpTabSession;
  isVisible: boolean;
  isSplitMode: boolean;
}

export const RdpCanvasPane: React.FC<RdpCanvasPaneProps> = ({
  session,
  isVisible,
  isSplitMode,
}) => {
  const {
    config,
    updateSessionState,
    closeSession,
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
  } = useRdpStore();

  const [toolbarRef, toolbarWidth] = useElementWidth<HTMLDivElement>();
  const showLabels = toolbarWidth >= 980;
  const showCadLabel = toolbarWidth >= 760;
  const isSessionFullscreen =
    isNativeFullscreen || fullscreenSessionId === session.sessionId;
  const fullscreenToolbar = useAutoHideToolbar(isSessionFullscreen, toolbarRef);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hasReceivedRealFrameRef = useRef<boolean>(false);
  const lastMouseMoveSentRef = useRef<number>(0);
  const [hasRealFrame, setHasRealFrame] = useState(false);
  const [resolutionPreset, setResolutionPreset] = useState<string>("hidpi");
  const [notice, setNotice] = useState<string | null>(null);
  /** Clipboard file transfer shown in the bottom-right card (null = hidden). */
  const [fileTransfer, setFileTransfer] = useState<ClipboardFileTransfer | null>(null);
  const dismissFileTransfer = useCallback(() => setFileTransfer(null), []);
  const [reconnectCountdown, setReconnectCountdown] = useState<number | null>(null);
  /** "Reconnect automatically if this session drops" watch (never acts on a healthy session). */
  const [autoReconnect, setAutoReconnect] = useState<boolean>(false);
  /** Resolution chosen while connected; applied only when the user confirms the reconnect. */
  const [pendingPreset, setPendingPreset] = useState<string | null>(null);
  /** Whether the keyboard-release hint was already shown for this session. */
  const keyboardHintShownRef = useRef<boolean>(false);

  const hostEntry =
    config?.hosts.find((h) => h.id === session.hostId) ||
    adhocHosts[session.hostId];
  /** Connect-time login hosts re-enter their login instead of opening the vault. */
  const isPromptHost = hostEntry?.credentialId === PROMPT_CREDENTIAL_ID;
  const t = getTranslations(config?.settings.language);

  // Handle incoming Rust IPC stream events (dirty rectangles & state updates)
  const handleStreamEvent = useCallback(
    (event: RdpStreamEvent) => {
      if (event.type === "state") {
        const canvas = canvasRef.current;
        if (
          canvas &&
          event.width > 0 &&
          event.height > 0 &&
          (canvas.width !== event.width || canvas.height !== event.height)
        ) {
          canvas.width = event.width;
          canvas.height = event.height;
        }

        updateSessionState(session.sessionId, {
          status: event.status,
          statusMessage: event.message,
          width: event.width || session.width,
          height: event.height || session.height,
        });
      } else if (event.type === "frame") {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        try {
          const binary = atob(event.rgbaBase64);
          const expectedLen = event.width * event.height * 4;
          if (binary.length < expectedLen) return;

          const bytes = new Uint8ClampedArray(expectedLen);
          for (let i = 0; i < expectedLen; i++) {
            bytes[i] = binary.charCodeAt(i);
          }

          if (!hasReceivedRealFrameRef.current) {
            hasReceivedRealFrameRef.current = true;
            setHasRealFrame(true);
            canvas.focus();
          }

          const imgData = new ImageData(bytes, event.width, event.height);
          ctx.putImageData(imgData, event.x, event.y);
        } catch {
          // ignore malformed frame chunk
        }
      } else if (event.type === "clipboard") {
        // The backend already wrote the text into the local clipboard; just confirm it.
        setNotice(`${t.clipboardSyncedFromRemote} (${event.chars} ${t.charsUnit})`);
        setTimeout(() => setNotice(null), 2500);
      } else if (event.type === "clipboardFiles") {
        const { direction, state, fileCount, doneBytes, totalBytes, detail } = event;
        setFileTransfer(state === "cancelled" ? null : { direction, state, fileCount, doneBytes, totalBytes, detail });
      }
    },
    [session.height, session.sessionId, session.width, t.charsUnit, t.clipboardSyncedFromRemote, updateSessionState]
  );

  const connectWithContainerSize = useCallback(
    (overridePreset?: string) => {
      const preset = overridePreset ?? resolutionPreset;
      const rect = containerRef.current?.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;

      let rawW = 1920;
      let rawH = 1080;

      if (preset === "1920x1080") {
        rawW = 1920;
        rawH = 1080;
      } else if (preset === "1600x900") {
        rawW = 1600;
        rawH = 900;
      } else if (preset === "2560x1440") {
        rawW = 2560;
        rawH = 1440;
      } else if (preset === "css") {
        rawW = rect && rect.width > 100 ? Math.max(800, Math.floor(rect.width)) : 1280;
        rawH = rect && rect.height > 100 ? Math.max(600, Math.floor(rect.height)) : 800;
      } else {
        rawW =
          rect && rect.width > 100
            ? Math.max(1024, Math.floor(rect.width * dpr))
            : Math.floor(1280 * dpr);
        rawH =
          rect && rect.height > 100
            ? Math.max(720, Math.floor(rect.height * dpr))
            : Math.floor(800 * dpr);
      }

      const targetW = Math.min(4096, rawW - (rawW % 4));
      const targetH = Math.min(2160, rawH - (rawH % 2));

      hasReceivedRealFrameRef.current = false;
      setHasRealFrame(false);

      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      updateSessionState(session.sessionId, {
        width: targetW,
        height: targetH,
        status: "connecting",
        statusMessage: `${t.rdpConnectingStatus} ${session.hostAddress}:${session.port} (${targetW}×${targetH}, 32-bit)...`,
      });

      tauriApi
        .startEmbeddedRdpSession({
          sessionId: session.sessionId,
          hostId: session.hostId,
          width: targetW,
          height: targetH,
          onEvent: handleStreamEvent,
        })
        .catch((err: unknown) => {
          updateSessionState(session.sessionId, {
            status: "error",
            statusMessage: err instanceof Error ? err.message : String(err),
          });
        });
    },
    [
      handleStreamEvent,
      resolutionPreset,
      session.hostAddress,
      session.hostId,
      session.port,
      session.sessionId,
      t.rdpConnectingStatus,
      updateSessionState,
    ]
  );

  const hasStartedInitialConnectRef = useRef<boolean>(false);
  useEffect(() => {
    if (hasStartedInitialConnectRef.current) return;
    hasStartedInitialConnectRef.current = true;
    connectWithContainerSize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.sessionId]);

  const prevVisibleRef = useRef<boolean>(isVisible);
  useEffect(() => {
    tauriApi.setRdpSessionVisibility(session.sessionId, isVisible);
    if (isVisible && !prevVisibleRef.current && hasReceivedRealFrameRef.current) {
      tauriApi.sendRdpInput(session.sessionId, { kind: "requestFullFrame" });
    }
    prevVisibleRef.current = isVisible;
  }, [isVisible, session.sessionId]);

  // Auto-reconnect is a watch, not an action: it only arms a countdown when the session actually
  // drops (error / remote close). Toggling it on a healthy session never disconnects anything.
  useEffect(() => {
    const dropped = session.status === "error" || session.status === "disconnected";
    if (autoReconnect && dropped && reconnectCountdown === null) {
      setReconnectCountdown(5);
    } else if (!dropped && reconnectCountdown !== null) {
      setReconnectCountdown(null);
    }
  }, [autoReconnect, reconnectCountdown, session.status]);

  useEffect(() => {
    if (reconnectCountdown === null) return;
    if (reconnectCountdown <= 0) {
      setReconnectCountdown(null);
      connectWithContainerSize();
      return;
    }
    const timer = setTimeout(() => {
      setReconnectCountdown((c) => (c !== null ? c - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [connectWithContainerSize, reconnectCountdown]);

  const translateCanvasCoords = (
    e: React.MouseEvent<HTMLCanvasElement>
  ): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();

    if (!session.scaleToFit) {
      const scaleX = canvas.width / Math.max(1, rect.width);
      const scaleY = canvas.height / Math.max(1, rect.height);
      return {
        x: Math.max(0, Math.min(canvas.width - 1, Math.floor((e.clientX - rect.left) * scaleX))),
        y: Math.max(0, Math.min(canvas.height - 1, Math.floor((e.clientY - rect.top) * scaleY))),
      };
    }

    const canvasRatio = canvas.width / Math.max(1, canvas.height);
    const elemRatio = rect.width / Math.max(1, rect.height);
    let renderW = rect.width;
    let renderH = rect.height;
    let offsetX = 0;
    let offsetY = 0;

    if (elemRatio > canvasRatio) {
      renderW = rect.height * canvasRatio;
      offsetX = (rect.width - renderW) / 2;
    } else {
      renderH = rect.width / canvasRatio;
      offsetY = (rect.height - renderH) / 2;
    }

    const relX = (e.clientX - rect.left - offsetX) / Math.max(1, renderW);
    const relY = (e.clientY - rect.top - offsetY) / Math.max(1, renderH);

    return {
      x: Math.max(0, Math.min(canvas.width - 1, Math.floor(relX * canvas.width))),
      y: Math.max(0, Math.min(canvas.height - 1, Math.floor(relY * canvas.height))),
    };
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (session.status !== "connected") return;
    const now = performance.now();
    if (now - lastMouseMoveSentRef.current < 14) return;
    lastMouseMoveSentRef.current = now;
    const { x, y } = translateCanvasCoords(e);
    tauriApi.sendRdpInput(session.sessionId, {
      kind: "mouseMove",
      x,
      y,
    });
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    canvasRef.current?.focus();
    if (session.status !== "connected") return;
    const { x, y } = translateCanvasCoords(e);
    tauriApi.sendRdpInput(session.sessionId, {
      kind: "mouseButton",
      button: e.button,
      pressed: true,
      x,
      y,
    });
  };

  const handleCanvasMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (session.status !== "connected") return;
    const { x, y } = translateCanvasCoords(e);
    tauriApi.sendRdpInput(session.sessionId, {
      kind: "mouseButton",
      button: e.button,
      pressed: false,
      x,
      y,
    });
  };

  const handleCanvasWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (session.status !== "connected") return;
    const { x, y } = translateCanvasCoords(e);
    const step = e.deltaY < 0 ? 120 : -120;
    tauriApi.sendRdpInput(session.sessionId, {
      kind: "mouseWheel",
      deltaY: step,
      x,
      y,
    });
  };

  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    // Ctrl+Alt+Home releases the keyboard back to TermGrid (same chord as mstsc), so keyboard-only
    // users are never trapped inside the remote desktop.
    if (e.ctrlKey && e.altKey && e.key === "Home") {
      e.preventDefault();
      e.currentTarget.blur();
      return;
    }
    if (isAppShortcut(e)) return;
    if (session.status !== "connected") return;
    e.preventDefault();
    e.stopPropagation();

    const mapped = mapKeyCodeToXtScancode(e.code);
    if (mapped) {
      tauriApi.sendRdpInput(session.sessionId, {
        kind: "keyScancode",
        scancode: mapped.scancode,
        pressed: true,
        extended: mapped.extended,
      });
    }
  };

  const handleCanvasKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if ((e.ctrlKey && e.altKey && e.key === "Home") || isAppShortcut(e)) return;
    if (session.status !== "connected") return;
    e.preventDefault();
    e.stopPropagation();

    const mapped = mapKeyCodeToXtScancode(e.code);
    if (mapped) {
      tauriApi.sendRdpInput(session.sessionId, {
        kind: "keyScancode",
        scancode: mapped.scancode,
        pressed: false,
        extended: mapped.extended,
      });
    }
  };

  const handleSendCtrlAltDel = () => {
    tauriApi.sendRdpInput(session.sessionId, { kind: "ctrlAltDel" });
    setNotice(t.sentCtrlAltDelNotice);
    setTimeout(() => setNotice(null), 2200);
  };

  const handleAutoTypeSnippet = (command: string, name: string) => {
    tauriApi.sendRdpInput(session.sessionId, {
      kind: "autoTypeText",
      text: command,
    });
    setNotice(`${t.autoTypedSnippetNotice}${name}`);
    setTimeout(() => setNotice(null), 2500);
  };

  // Clipboard sharing (CLIPRDR): whenever focus enters the remote desktop, let the backend
  // advertise new local clipboard text. The backend ignores unchanged text, so this is cheap.
  const clipboardEnabled = hostEntry?.enableClipboard ?? false;
  const requestClipboardSync = useCallback(() => {
    if (!clipboardEnabled || session.status !== "connected") return;
    void tauriApi.sendRdpInput(session.sessionId, { kind: "syncLocalClipboard" });
  }, [clipboardEnabled, session.sessionId, session.status]);

  // Alt-Tab back into the app while the remote desktop keeps focus does not re-fire `focus` on the
  // canvas, so also sync when the window regains focus.
  useEffect(() => {
    const handleWindowFocus = () => {
      if (document.activeElement === canvasRef.current) requestClipboardSync();
    };
    window.addEventListener("focus", handleWindowFocus);
    return () => window.removeEventListener("focus", handleWindowFocus);
  }, [requestClipboardSync]);

  const otherSessions = sessions.filter((s) => s.sessionId !== activeSessionId);
  /** A clean remote-initiated close (sign-out, idle timeout) — shown neutrally, not as a failure. */
  const isEnded = session.status === "disconnected";
  const errorExplanation =
    session.status === "error" ? describeConnectionError(t, session.statusMessage) : null;

  const addressWithPort = `${session.hostAddress}:${session.port}`;
  const trimmedHostName = session.hostName.trim();
  const isNameSameAsAddress =
    trimmedHostName === session.hostAddress.trim() ||
    trimmedHostName === addressWithPort ||
    trimmedHostName.endsWith(`@${addressWithPort}`);
  const isAdhocSession = session.hostId.startsWith("adhoc-");
  const showIdentityInToolbar = isSplitMode || isSessionFullscreen || Boolean(undockedHostId);

  return (
    <div
      className={`relative flex flex-col h-full w-full bg-slate-950 select-none ${
        isVisible ? "flex" : "hidden"
      }`}
    >
      {/* Consolidated Single-Row Session Toolbar (h-9, Grouped by Function) */}
      {fullscreenToolbar.hotZone}
      <div
        ref={toolbarRef}
        {...fullscreenToolbar.toolbarHandlers}
        className={`h-9 flex items-center gap-3 border-b border-slate-800/80 bg-slate-925 px-3 text-xs shrink-0 ${fullscreenToolbar.toolbarClass}`}
      >
        {/* Left: Host Identity & Metadata Pill */}
        <div className="flex flex-1 items-center gap-2 min-w-0">
          {showIdentityInToolbar && (
            <>
              {isSplitMode && (
                <span className="rounded bg-indigo-500/25 border border-indigo-400/40 px-1 text-[10px] leading-4 font-semibold text-indigo-200">
                  {session.sessionId === activeSessionId
                    ? t.splitLeftBadge
                    : t.splitRightBadge}
                </span>
              )}
              <StatusDot status={reconnectCountdown !== null ? "reconnecting" : session.status} />
              <ProtocolBadge protocol="rdp" />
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
            <span className="min-w-0 truncate text-[11px] text-slate-400 font-mono tabular-nums">
              :{session.port}
            </span>
          )}
          {isAdhocSession && (
            <span className="shrink-0 whitespace-nowrap inline-flex items-center rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              {t.quickConnectBadge}
            </span>
          )}
        </div>

        {/* Right: Segmented Control Clusters */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Cluster 1: Display & Resolution */}
          <div className="flex items-center rounded-md border border-slate-800 bg-slate-900/90 p-0.5 gap-0.5">
            <select
              value={pendingPreset ?? resolutionPreset}
              onChange={(e) => {
                const next = e.target.value;
                if (session.status === "connected") {
                  // Changing resolution reconnects; never drop a live session on a dropdown change.
                  setPendingPreset(next === resolutionPreset ? null : next);
                  return;
                }
                setResolutionPreset(next);
                connectWithContainerSize(next);
              }}
              title={t.selectResolutionTooltip}
              className="shrink-0 rounded bg-transparent hover:bg-slate-800 px-1.5 py-0.5 text-[11px] font-mono text-slate-200 cursor-pointer tabular-nums"
            >
              <option value="hidpi" className="bg-slate-900">
                HiDPI {session.width}×{session.height}
              </option>
              <option value="1920x1080" className="bg-slate-900">
                1920×1080 (FHD)
              </option>
              <option value="2560x1440" className="bg-slate-900">
                2560×1440 (2K)
              </option>
              <option value="1600x900" className="bg-slate-900">
                1600×900 (HD+)
              </option>
              <option value="css" className="bg-slate-900">
                {t.windowStandard1x}
              </option>
            </select>

            {pendingPreset && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const next = pendingPreset;
                    setPendingPreset(null);
                    setResolutionPreset(next);
                    connectWithContainerSize(next);
                  }}
                  className="shrink-0 whitespace-nowrap rounded bg-blue-600 hover:bg-blue-500 px-2 py-0.5 text-[11px] font-medium text-white transition-colors"
                >
                  {t.applyReconnectBtn}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingPreset(null)}
                  title={t.cancelBtn}
                  aria-label={t.cancelBtn}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
                >
                  <X className="w-3 h-3" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() =>
                updateSessionState(session.sessionId, {
                  scaleToFit: !session.scaleToFit,
                })
              }
              title={t.scaleToFitTooltip}
              aria-pressed={session.scaleToFit}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                session.scaleToFit
                  ? "bg-blue-600/20 text-blue-300"
                  : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              <Maximize2 className="w-3 h-3" />
              <span>{session.scaleToFit ? t.fitMode : "1:1"}</span>
            </button>

            <button
              type="button"
              onClick={() => connectWithContainerSize()}
              title={t.reconnectFitTooltip}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-slate-100 transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              {showLabels && <span>{t.reconnectFitBtn}</span>}
            </button>
          </div>

          {/* Cluster 2: Remote Input & Clipboard */}
          <div className="flex items-center rounded-md border border-slate-800 bg-slate-900/90 p-0.5 gap-0.5">
            <button
              type="button"
              onClick={handleSendCtrlAltDel}
              title={t.sendCtrlAltDelTooltip}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-amber-300 transition-colors"
            >
              <ShieldAlert className="w-3 h-3 text-amber-400/80" />
              {showCadLabel && <span>Ctrl+Alt+Del</span>}
            </button>

            <SnippetMenu
              label={t.snippetsBtn}
              header={t.autoTypeHeader}
              emptyText={t.noSnippetsYet}
              snippets={config?.snippets ?? []}
              language={config?.settings.language}
              onPick={(snip, localizedName) => handleAutoTypeSnippet(snip.command, localizedName)}
              showLabel={showLabels}
            />

          </div>

          {/* Cluster 3: Window & Session Lifecycle */}
          <div className="flex items-center rounded-md border border-slate-800 bg-slate-900/90 p-0.5 gap-0.5">
            <button
              type="button"
              onClick={() => {
                if (autoReconnect) setReconnectCountdown(null);
                setAutoReconnect(!autoReconnect);
              }}
              title={t.autoReconnectTooltip}
              aria-label={t.autoReconnectTooltip}
              aria-pressed={autoReconnect}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                autoReconnect
                  ? "bg-blue-600/20 text-blue-300"
                  : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              <RotateCcw className="w-3 h-3" />
              {showLabels && <span>{t.autoReconnectBtn}</span>}
              {reconnectCountdown !== null && (
                <span className="font-mono tabular-nums">{reconnectCountdown}s</span>
              )}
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
                className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                  isSplitMode
                    ? "bg-indigo-600/30 text-indigo-300"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                <Columns className="w-3 h-3" />
              </button>
            )}

            <button
              type="button"
              onClick={() => void undockSession(session.sessionId)}
              title={undockedHostId ? t.redockTooltip : t.undockTooltip}
              aria-label={undockedHostId ? t.redockTooltip : t.undockTooltip}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-slate-100 transition-colors"
            >
              {undockedHostId ? (
                <>
                  <PanelTopOpen className="w-3 h-3 text-blue-400" />
                  {showLabels && <span>{t.redockBtn}</span>}
                </>
              ) : (
                <>
                  <ExternalLink className="w-3 h-3" />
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
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                isSessionFullscreen
                  ? "bg-blue-600/20 text-blue-300"
                  : "text-slate-300 hover:bg-slate-800 hover:text-slate-100"
              }`}
            >
              {isSessionFullscreen ? (
                <>
                  <Minimize className="w-3 h-3" />
                  {showLabels && <span>{t.exitFullscreenBtn}</span>}
                </>
              ) : (
                <>
                  <Maximize className="w-3 h-3" />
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

      {/* Full-Bleed Embedded HTML5 <Canvas> Viewport */}
      <div
        ref={containerRef}
        className="relative flex-1 flex items-center justify-center overflow-auto bg-slate-950"
      >
        <PaneNotice message={notice} />
        {fileTransfer && (
          <ClipboardTransferCard
            t={t}
            transfer={fileTransfer}
            onAccept={() => tauriApi.sendRdpInput(session.sessionId, { kind: "acceptClipboardDownload" })}
            onCancel={() => {
              tauriApi.sendRdpInput(session.sessionId, { kind: "cancelClipboardTransfer" });
              setFileTransfer(null);
            }}
            onDismiss={dismissFileTransfer}
          />
        )}
        <canvas
          ref={canvasRef}
          tabIndex={0}
          onMouseMove={handleCanvasMouseMove}
          onMouseDown={handleCanvasMouseDown}
          onMouseUp={handleCanvasMouseUp}
          onWheel={handleCanvasWheel}
          onKeyDown={handleCanvasKeyDown}
          onKeyUp={handleCanvasKeyUp}
          onFocus={() => {
            requestClipboardSync();
            // First time the remote takes the keyboard, say how to get it back.
            if (!keyboardHintShownRef.current && session.status === "connected") {
              keyboardHintShownRef.current = true;
              setNotice(t.keyboardReleaseHint);
              setTimeout(() => setNotice(null), 3500);
            }
          }}
          aria-label={`${session.hostName} — ${t.keyboardReleaseHint}`}
          onContextMenu={(e) => e.preventDefault()}
          className={
            session.scaleToFit
              ? "w-full h-full object-contain cursor-default focus:outline-none"
              : "cursor-default focus:outline-none"
          }
        />

        {/* Connection Progress Overlay */}
        {(session.status === "connecting" ||
          (session.status === "connected" && !hasRealFrame)) && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-6">
            <div className="max-w-md w-full rounded-xl border border-slate-800 bg-slate-925 p-6 text-center shadow-2xl">
              <Loader2 className="w-7 h-7 text-blue-400 animate-spin mx-auto mb-3" />
              <h3 className="text-sm font-semibold text-slate-100 mb-1">
                {t.connectingTo} {session.hostName}
              </h3>
              <p className="text-xs font-mono text-slate-400 tabular-nums mb-3">
                {session.hostAddress}:{session.port}
              </p>
              <p className="text-xs text-slate-300 bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2 mb-4 font-mono">
                {session.statusMessage}
              </p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => closeSession(session.sessionId)}
                  className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 font-medium transition-colors"
                >
                  {t.cancelConnectBtn}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Error / Session-Ended Overlay Card */}
        {(session.status === "error" || session.status === "disconnected") && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/90 backdrop-blur-sm p-6">
            <div className="max-w-lg w-full rounded-xl border border-slate-800 bg-slate-925 p-6 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.6)]">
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
                    {isEnded ? t.sessionEndedTitle : t.cannotConnectTo} {session.hostName} ({session.hostAddress}:{session.port})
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
                      hint={errorExplanation?.hint ?? t.rdpErrorHint}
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
                    {t.editHostBtn}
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
                  onClick={() => connectWithContainerSize()}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-1.5 text-xs font-medium text-white transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {isEnded ? t.reconnectBtn : t.retryConnectBtn}
                </button>
              </div>
            </div>
          </div>
        )}

        {!isVisible && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/80">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <EyeOff className="w-4 h-4" />
              <span>{t.backgroundPausedOverlay}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
