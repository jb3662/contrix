import React, { useEffect, useState, useCallback } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Folder,
  FileText,
  Upload,
  Download,
  FolderPlus,
  Trash2,
  RefreshCw,
  ArrowUp,
  Columns,
  X,
  HardDrive,
  Search,
  AlertTriangle,
  KeyRound,
  Edit3,
  Loader2,
  ExternalLink,
  PanelTopOpen,
  Maximize,
  Minimize,
} from "lucide-react";
import { tauriApi } from "../services/tauriBridge";
import { PROMPT_CREDENTIAL_ID, useRdpStore } from "../store/useRdpStore";
import { getTranslations } from "../i18n/translations";
import type { RdpTabSession, SftpFileEntry } from "../types/rdp";
import { ConfirmButton, ConnectionErrorDetails, PaneNotice, ProtocolBadge, StatusDot, type NoticeTone } from "./ui";
import { describeConnectionError } from "../utils/connectionErrors";
import { formatBytes } from "../utils/format";

interface SftpBrowserPaneProps {
  session: RdpTabSession;
  isVisible: boolean;
  isSplitMode: boolean;
  /** When true, renders as a compact side drawer inside an SSH Terminal tab */
  isEmbeddedDrawer?: boolean;
  onCloseDrawer?: () => void;
}

function formatTimestamp(unixSeconds: number | null): string {
  if (!unixSeconds) return "—";
  const d = new Date(unixSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export const SftpBrowserPane: React.FC<SftpBrowserPaneProps> = ({
  session,
  isVisible,
  isSplitMode,
  isEmbeddedDrawer = false,
  onCloseDrawer,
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

  const isSessionFullscreen =
    isNativeFullscreen || fullscreenSessionId === session.sessionId;

  const [currentPath, setCurrentPath] = useState<string>(".");
  const [pathInput, setPathInput] = useState<string>(".");
  const [entries, setEntries] = useState<SftpFileEntry[]>([]);
  const [filterText, setFilterText] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [transferStatus, setTransferStatusRaw] = useState<{ message: string; tone: NoticeTone } | null>(null);
  const [isTransferring, setIsTransferring] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isCreatingFolder, setIsCreatingFolder] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>("");
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [lastClickedFilePath, setLastClickedFilePath] = useState<string | null>(null);

  const hostEntry =
    config?.hosts.find((h) => h.id === session.hostId) ||
    adhocHosts[session.hostId];
  /** Connect-time login hosts re-enter their login instead of opening the vault. */
  const isPromptHost = hostEntry?.credentialId === PROMPT_CREDENTIAL_ID;
  const downloadPath = config?.settings.sftpDownloadPath || "D:\\RDP_Share";
  const otherSessions = sessions.filter((s) => s.sessionId !== activeSessionId);
  const t = getTranslations(config?.settings.language);

  const setTransferStatus = (message: string | null, tone: NoticeTone = "busy") =>
    setTransferStatusRaw(message ? { message, tone } : null);

  /** A failed upload / download / mkdir / delete keeps the listing and shows a dismissable notice. */
  const reportOpError = (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setTransferStatus(`${t.sftpOperationFailed}: ${msg}`, "error");
    setTimeout(() => setTransferStatusRaw((cur) => (cur?.tone === "error" ? null : cur)), 8000);
  };

  const loadDirectory = useCallback(
    async (targetPath: string) => {
      setLoading(true);
      setErrorMessage(null);
      if (!isEmbeddedDrawer) {
        updateSessionState(session.sessionId, {
          status: "connecting",
          statusMessage: `${t.sftpLoadingStatus} ${targetPath}...`,
        });
      }

      try {
        const res = await tauriApi.sftpListDir(session.hostId, targetPath);
        setCurrentPath(res.canonicalPath);
        setPathInput(res.canonicalPath);
        setEntries(res.entries);
        setSelectedPaths([]);
        setLastClickedFilePath(null);

        if (!isEmbeddedDrawer) {
          updateSessionState(session.sessionId, {
            status: "connected",
            statusMessage: `${t.sftpConnectedStatus} (${res.canonicalPath})`,
          });
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg);
        if (!isEmbeddedDrawer) {
          updateSessionState(session.sessionId, {
            status: "error",
            statusMessage: msg,
          });
        }
      } finally {
        setLoading(false);
      }
    },
    [isEmbeddedDrawer, session.hostId, session.sessionId, updateSessionState, t.sftpLoadingStatus, t.sftpConnectedStatus]
  );

  useEffect(() => {
    loadDirectory(".");
  }, [loadDirectory]);

  const handleGoUp = () => {
    if (!currentPath || currentPath === "/") return;
    const normalized = currentPath.replace(/\/+$/, "");
    const lastSlash = normalized.lastIndexOf("/");
    const parent = lastSlash <= 0 ? "/" : normalized.slice(0, lastSlash);
    loadDirectory(parent);
  };

  const handleUploadClick = async () => {
    try {
      const selected = await open({
        multiple: true,
        title: `${t.sftpUploadDialogTitle} → ${currentPath}`,
      });
      if (!selected) return;

      const files = Array.isArray(selected) ? selected : [selected];
      if (files.length === 0) return;
      setIsTransferring(true);

      for (let i = 0; i < files.length; i++) {
        const localFile = files[i];
        setTransferStatus(`${t.sftpUploadingStatus} (${i + 1}/${files.length}): ${localFile}...`);
        await tauriApi.sftpUploadFile(session.hostId, localFile, currentPath);
      }

      setTransferStatus(`${t.sftpUploadedPrefix} ${files.length} ${t.sftpFilesUnit} → ${currentPath}`, "success");
      setTimeout(() => setTransferStatus(null), 3000);
      await loadDirectory(currentPath);
    } catch (err: unknown) {
      reportOpError(err);
    } finally {
      setIsTransferring(false);
    }
  };

  const handleDownloadEntry = async (
    entry: SftpFileEntry,
    quickToDownloadFolder: boolean
  ) => {
    try {
      let destPath: string | null = null;
      if (quickToDownloadFolder) {
        const cleanBase = downloadPath.replace(/[\\/]+$/, "");
        destPath = `${cleanBase}\\${entry.name}`;
      } else if (entry.isDir) {
        const picked = await open({
          directory: true,
          multiple: false,
          defaultPath: downloadPath,
          title: `${t.sftpSelectDestFolderTitle} (${entry.name})`,
        });
        if (!picked) return;
        const baseDir = (Array.isArray(picked) ? picked[0] : picked).replace(
          /[\\/]+$/,
          ""
        );
        destPath = `${baseDir}\\${entry.name}`;
      } else {
        destPath = await save({
          defaultPath: entry.name,
          title: `${t.sftpDownloadDialogTitle} ${entry.name}`,
        });
      }

      if (!destPath) return;

      setIsTransferring(true);
      setTransferStatus(`${t.sftpDownloadingStatus} ${entry.name} → ${destPath}...`);
      const result = entry.isDir
        ? await tauriApi.sftpDownloadDir(
            session.hostId,
            entry.path,
            destPath,
            quickToDownloadFolder
          )
        : await tauriApi.sftpDownloadFile(
            session.hostId,
            entry.path,
            destPath,
            quickToDownloadFolder
          );
      setTransferStatus(
        `${t.sftpDownloadedStatus}: ${entry.name} (${formatBytes(result.bytes)}) → ${result.savedPath}`,
        "success"
      );
      setTimeout(() => setTransferStatus(null), 3500);
    } catch (err: unknown) {
      reportOpError(err);
    } finally {
      setIsTransferring(false);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    const target = currentPath.endsWith("/")
      ? `${currentPath}${newFolderName.trim()}`
      : `${currentPath}/${newFolderName.trim()}`;

    try {
      setLoading(true);
      await tauriApi.sftpCreateDir(session.hostId, target);
      setNewFolderName("");
      setIsCreatingFolder(false);
      await loadDirectory(currentPath);
    } catch (err: unknown) {
      reportOpError(err);
      setLoading(false);
    }
  };

  const handleDeleteEntry = async (entry: SftpFileEntry) => {
    try {
      setTransferStatus(`${t.sftpDeletingStatus} ${entry.name}...`);
      await tauriApi.sftpDeleteEntry(session.hostId, entry.path, entry.isDir);
      setTransferStatus(`${t.sftpDeletedStatus} ${entry.name}`, "success");
      setTimeout(() => setTransferStatus(null), 2000);
      await loadDirectory(currentPath);
    } catch (err: unknown) {
      reportOpError(err);
    }
  };

  const filteredEntries = entries.filter((item) => {
    if (!filterText.trim()) return true;
    return item.name.toLowerCase().includes(filterText.trim().toLowerCase());
  });

  const selectableEntries = filteredEntries;
  const selectedSet = new Set(selectedPaths);
  const selectedEntries = entries.filter((e) => selectedSet.has(e.path));
  const allVisibleFilesSelected =
    selectableEntries.length > 0 &&
    selectableEntries.every((f) => selectedSet.has(f.path));

  const handleToggleSelectAll = () => {
    if (allVisibleFilesSelected) {
      const visibleSet = new Set(selectableEntries.map((f) => f.path));
      setSelectedPaths((prev) => prev.filter((p) => !visibleSet.has(p)));
    } else {
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        for (const f of selectableEntries) {
          next.add(f.path);
        }
        return Array.from(next);
      });
    }
  };

  const handleToggleSelectFile = (
    filePath: string,
    shiftKey: boolean
  ) => {
    if (shiftKey && lastClickedFilePath && lastClickedFilePath !== filePath) {
      const entryPaths = selectableEntries.map((f) => f.path);
      const startIdx = entryPaths.indexOf(lastClickedFilePath);
      const endIdx = entryPaths.indexOf(filePath);
      if (startIdx !== -1 && endIdx !== -1) {
        const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const rangePaths = entryPaths.slice(from, to + 1);
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          for (const p of rangePaths) {
            next.add(p);
          }
          return Array.from(next);
        });
        setLastClickedFilePath(filePath);
        return;
      }
    }

    setSelectedPaths((prev) =>
      prev.includes(filePath)
        ? prev.filter((p) => p !== filePath)
        : [...prev, filePath]
    );
    setLastClickedFilePath(filePath);
  };

  const handleBatchDownload = async (quickToDownloadFolder: boolean) => {
    if (selectedEntries.length === 0) return;
    try {
      let targetDir: string | null = null;
      if (quickToDownloadFolder) {
        targetDir = downloadPath.replace(/[\\/]+$/, "");
      } else {
        const picked = await open({
          directory: true,
          multiple: false,
          defaultPath: downloadPath,
          title: `${t.sftpSelectDestFolderTitle} (${selectedEntries.length} ${t.totalItemsSuffix})`,
        });
        if (!picked) return;
        targetDir = (Array.isArray(picked) ? picked[0] : picked).replace(
          /[\\/]+$/,
          ""
        );
      }

      if (!targetDir) return;

      setIsTransferring(true);
      let totalBytes = 0;

      for (let i = 0; i < selectedEntries.length; i++) {
        const item = selectedEntries[i];
        const destPath = `${targetDir}\\${item.name}`;
        setTransferStatus(
          `${t.sftpDownloadingStatus} (${i + 1}/${selectedEntries.length}): ${item.name} → ${targetDir}...`
        );
        const result = item.isDir
          ? await tauriApi.sftpDownloadDir(
              session.hostId,
              item.path,
              destPath,
              true
            )
          : await tauriApi.sftpDownloadFile(
              session.hostId,
              item.path,
              destPath,
              true
            );
        totalBytes += result.bytes;
      }

      setTransferStatus(
        `${t.sftpDownloadedStatus}: ${selectedEntries.length} ${t.totalItemsSuffix} (${formatBytes(totalBytes)}) → ${targetDir}`,
        "success"
      );
      setSelectedPaths([]);
      setTimeout(() => setTransferStatus(null), 4000);
    } catch (err: unknown) {
      reportOpError(err);
    } finally {
      setIsTransferring(false);
    }
  };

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
      className={`flex flex-col h-full w-full bg-slate-950 select-none ${
        isVisible ? "flex" : "hidden"
      }`}
    >
      {/* Top Toolbar */}
      <div className="h-9 flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-925 px-3 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {!isEmbeddedDrawer && (
            <>
              {showIdentityInToolbar && (
                <>
                  {isSplitMode && (
                    <span className="rounded bg-indigo-500/25 border border-indigo-400/40 px-1 text-[10px] leading-4 font-semibold text-indigo-200">
                      {session.sessionId === activeSessionId
                        ? t.splitLeftBadge
                        : t.splitRightBadge}
                    </span>
                  )}
                  <StatusDot
                    status={
                      errorMessage
                        ? "error"
                        : loading
                        ? "connecting"
                        : session.status === "connected"
                        ? "connected"
                        : "idle"
                    }
                  />
                  <ProtocolBadge protocol="sftp" />
                  <span className="font-semibold text-slate-100 truncate">
                    {session.hostName}
                  </span>
                </>
              )}
              {!isNameSameAsAddress && (
                <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                  {addressWithPort}
                </span>
              )}
              {!showIdentityInToolbar && trimmedHostName === session.hostAddress.trim() && (
                <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                  :{session.port}
                </span>
              )}
              {isAdhocSession && (
                <span className="inline-flex items-center rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                  {t.quickConnectBadge}
                </span>
              )}
            </>
          )}
          {isEmbeddedDrawer && (
            <span className="font-semibold text-slate-200 flex items-center gap-1.5">
              <Folder className="w-3.5 h-3.5 text-amber-400" fill="currentColor" aria-hidden="true" />
              <span>{t.sftpDrawerTitle}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {selectedEntries.length > 0 && (
            <div className="flex items-center rounded-md border border-blue-500/40 bg-blue-500/10 p-0.5 gap-0.5">
              <button
                type="button"
                onClick={() => void handleBatchDownload(false)}
                disabled={isTransferring}
                title={t.sftpBatchDownloadToFolderTooltip}
                className="flex items-center gap-1 rounded bg-blue-600 hover:bg-blue-500 px-2 py-0.5 text-[11px] font-medium text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isTransferring ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Download className="w-3 h-3" />
                )}
                <span>
                  {t.sftpBatchDownloadBtn} ({selectedEntries.length})
                </span>
              </button>
              <button
                type="button"
                onClick={() => void handleBatchDownload(true)}
                disabled={isTransferring}
                title={`${t.sftpBatchQuickDownloadTooltip} (${downloadPath})`}
                aria-label={`${t.sftpBatchQuickDownloadTooltip} (${downloadPath})`}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-blue-200 hover:bg-blue-500/20 hover:text-white transition-colors disabled:opacity-50"
              >
                <HardDrive className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => setSelectedPaths([])}
                disabled={isTransferring}
                title={t.sftpClearSelectionTooltip}
                aria-label={t.sftpClearSelectionTooltip}
                className="flex items-center rounded px-1 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Primary Upload & New Folder Cluster */}
          <div className="flex items-center rounded-md border border-slate-800 bg-slate-900/90 p-0.5 gap-0.5">
            <button
              type="button"
              onClick={handleUploadClick}
              disabled={isTransferring}
              title={t.uploadFilesTooltip}
              className="flex items-center gap-1 rounded bg-blue-600 hover:bg-blue-500 px-2 py-0.5 text-[11px] font-medium text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isTransferring ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
              <span>{t.uploadFilesBtn}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsCreatingFolder((prev) => !prev)}
              title={t.newFolderTooltip}
              className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 transition-colors"
            >
              <FolderPlus className="w-3 h-3 text-slate-400" />
              <span className="hidden sm:inline">{t.newFolderBtn}</span>
            </button>

            <button
              type="button"
              onClick={() => loadDirectory(currentPath)}
              title={t.refreshDirTooltip}
              aria-label={t.refreshDirTooltip}
              className="flex items-center rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin text-blue-400" : ""}`} />
            </button>
          </div>

          {!isEmbeddedDrawer ? (
            <div className="flex items-center rounded-md border border-slate-800 bg-slate-900/90 p-0.5 gap-0.5">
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
                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors ${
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
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-slate-100 transition-colors"
              >
                {undockedHostId ? (
                  <>
                    <PanelTopOpen className="w-3 h-3 text-blue-400" />
                    <span className="hidden lg:inline">{t.redockBtn}</span>
                  </>
                ) : (
                  <>
                    <ExternalLink className="w-3 h-3" />
                    <span className="hidden xl:inline">{t.undockBtn}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void toggleFullscreenSession(session.sessionId)}
                title={isSessionFullscreen ? t.exitFullscreenTooltip : t.enterFullscreenTooltip}
                aria-label={isSessionFullscreen ? t.exitFullscreenTooltip : t.enterFullscreenTooltip}
                aria-pressed={isSessionFullscreen}
                className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                  isSessionFullscreen
                    ? "bg-blue-600/20 text-blue-300"
                    : "text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                }`}
              >
                {isSessionFullscreen ? (
                  <>
                    <Minimize className="w-3 h-3" />
                    <span className="hidden xl:inline">{t.exitFullscreenBtn}</span>
                  </>
                ) : (
                  <>
                    <Maximize className="w-3 h-3" />
                    <span className="hidden xl:inline">{t.fullscreenBtn}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => closeSession(session.sessionId)}
                className="rounded px-2 py-0.5 text-[11px] font-medium text-red-300 hover:bg-red-500/20 transition-colors"
              >
                {t.disconnectBtn}
              </button>
            </div>
          ) : (
            onCloseDrawer && (
              <button
                type="button"
                onClick={onCloseDrawer}
                title={t.collapseSftpDrawerTooltip}
                aria-label={t.collapseSftpDrawerTooltip}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )
          )}
        </div>
      </div>

      {/* Path Navigation & Filter Bar */}
      <div className="flex items-center gap-2 border-b border-slate-800/70 bg-slate-900/50 px-3 py-1.5 text-xs shrink-0">
        <button
          type="button"
          onClick={handleGoUp}
          disabled={currentPath === "/" || loading}
          title={t.goUpTooltip}
          aria-label={t.goUpTooltip}
          className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-800 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-slate-300 transition-colors shrink-0"
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (pathInput.trim()) {
              loadDirectory(pathInput.trim());
            }
          }}
          className="flex-1 min-w-0"
        >
          <input
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            placeholder="/var/www"
            aria-label={t.remotePathLabel}
            className="w-full h-7 rounded-md border border-slate-800 bg-slate-950 px-2.5 text-xs font-mono text-slate-200 focus:border-blue-500 focus:outline-none"
          />
        </form>

        <div className="relative w-36 sm:w-48 shrink-0">
          <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-2" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t.filterFilenamePlaceholder}
            aria-label={t.filterFilenamePlaceholder}
            className="w-full h-7 rounded-md border border-slate-800 bg-slate-950 pl-7 pr-2 text-xs text-slate-200 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Inline New Folder Creation Bar */}
      {isCreatingFolder && (
        <form
          onSubmit={handleCreateFolder}
          className="flex items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2 text-xs"
        >
          <FolderPlus className="w-4 h-4 text-amber-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder={t.newRemoteFolderPlaceholder}
            className="flex-1 h-7 rounded-md border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="submit"
            className="h-7 rounded-md bg-blue-600 hover:bg-blue-500 px-3 text-xs font-medium text-white"
          >
            {t.createBtn}
          </button>
          <button
            type="button"
            onClick={() => setIsCreatingFolder(false)}
            className="h-7 rounded-md bg-slate-800 hover:bg-slate-700 px-2.5 text-xs text-slate-300"
          >
            {t.cancelBtn}
          </button>
        </form>
      )}

      {/* Main File Table Viewport */}
      <div className="relative flex-1 overflow-y-auto">
        <PaneNotice message={transferStatus?.message ?? null} tone={transferStatus?.tone} />
        {loading && entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-2">
            <Loader2 className="w-6 h-6 text-blue-400 animate-spin" />
            <span className="text-xs">{t.loadingSftpDir}</span>
          </div>
        ) : errorMessage ? (
          <div className="flex items-center justify-center h-full p-6">
            <div className="max-w-md w-full rounded-xl border border-slate-800 bg-slate-925 p-5 shadow-xl">
              <div className="flex items-start gap-3 mb-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-500/10 border border-red-500/25 text-red-400">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-xs font-semibold text-slate-100">
                    {t.sftpFailedTitle}
                  </h3>
                  <ConnectionErrorDetails
                    title={describeConnectionError(t, errorMessage)?.title}
                    hint={describeConnectionError(t, errorMessage)?.hint ?? t.sftpListFailedHint}
                    raw={errorMessage}
                    detailsLabel={t.errorDetailsLabel}
                  />
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {hostEntry && (
                  <button
                    type="button"
                    onClick={() => setActiveModal({ type: "host", host: hostEntry })}
                    className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <Edit3 className="w-3 h-3 text-slate-400" />
                    {t.hostSettingsBtn}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                      isPromptHost
                        ? void repromptCredential(session.sessionId)
                        : setActiveModal({ type: "credentials" })
                    }
                  className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <KeyRound className="w-3 h-3 text-slate-400" />
                  {isPromptHost ? t.reenterCredentialBtn : t.credentialsVault}
                </button>
                <button
                  type="button"
                  onClick={() => loadDirectory(currentPath)}
                  className="flex items-center gap-1 rounded-lg bg-blue-600 hover:bg-blue-500 px-3 py-1.5 text-xs font-medium text-white"
                >
                  <RefreshCw className="w-3 h-3" />
                  {t.retryBtn}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-slate-925 border-b border-slate-800/80 text-[11px] text-slate-400 font-medium z-10">
              <tr>
                <th className="py-2 pl-3 pr-1 w-7">
                  <input
                    type="checkbox"
                    checked={allVisibleFilesSelected}
                    disabled={selectableEntries.length === 0}
                    onChange={handleToggleSelectAll}
                    title={t.sftpSelectAllTooltip}
                    aria-label={t.sftpSelectAllTooltip}
                    className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed align-middle"
                  />
                </th>
                <th className="py-2 px-2">{t.colName}</th>
                <th className="py-2 px-3 w-24 text-right">{t.colSize}</th>
                {!isEmbeddedDrawer && (
                  <th className="py-2 px-3 w-40 hidden md:table-cell">{t.colModified}</th>
                )}
                <th className="py-2 px-3 w-36 text-right">{t.colActions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/40">
              {currentPath !== "/" && (
                <tr
                  onClick={handleGoUp}
                  className="hover:bg-slate-900/80 cursor-pointer text-slate-400"
                >
                  <td className="py-2 pl-3 pr-1 w-7" />
                  <td className="py-2 px-2 flex items-center gap-2 font-mono">
                    <Folder className="w-4 h-4 text-amber-400/80 shrink-0" fill="currentColor" aria-hidden="true" />
                    <span>{t.parentDirRow}</span>
                  </td>
                  <td className="py-2 px-3 text-right font-mono">—</td>
                  {!isEmbeddedDrawer && (
                    <td className="py-2 px-3 hidden md:table-cell">—</td>
                  )}
                  <td className="py-2 px-3" />
                </tr>
              )}

              {filteredEntries.length === 0 ? (
                <tr>
                  <td
                    colSpan={isEmbeddedDrawer ? 4 : 5}
                    className="py-10 text-center text-slate-500"
                  >
                    {filterText.trim() && entries.length > 0 ? t.noFilterMatches : t.emptyRemoteDir}
                  </td>
                </tr>
              ) : (
                filteredEntries.map((entry) => {
                  const isEntrySelected = selectedSet.has(entry.path);
                  return (
                    <tr
                      key={entry.path}
                      onClick={(e) => {
                        if (entry.isDir && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                          loadDirectory(entry.path);
                        } else {
                          handleToggleSelectFile(entry.path, e.shiftKey);
                        }
                      }}
                      tabIndex={entry.isDir ? 0 : undefined}
                      onKeyDown={(e) => {
                        if (entry.isDir && e.key === "Enter" && e.target === e.currentTarget) {
                          e.preventDefault();
                          loadDirectory(entry.path);
                        }
                      }}
                      className={`group transition-colors cursor-pointer ${
                        isEntrySelected
                          ? "bg-blue-500/15 hover:bg-blue-500/20"
                          : "hover:bg-slate-900/80"
                      }`}
                    >
                      <td
                        className="py-2 pl-3 pr-1 w-7"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isEntrySelected}
                          onChange={(e) => {
                            const nativeEvt = e.nativeEvent as MouseEvent;
                            handleToggleSelectFile(
                              entry.path,
                              Boolean(nativeEvt?.shiftKey)
                            );
                          }}
                          aria-label={entry.name}
                          className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 cursor-pointer align-middle"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {entry.isDir ? (
                            <Folder className="w-4 h-4 text-amber-400 shrink-0" fill="currentColor" aria-hidden="true" />
                          ) : (
                            <FileText
                              className={`w-4 h-4 shrink-0 ${
                                isEntrySelected ? "text-blue-400" : "text-slate-400"
                              }`}
                            />
                          )}
                          <span
                            className={`truncate font-mono ${
                              entry.isDir
                                ? "text-slate-100 font-medium"
                                : isEntrySelected
                                ? "text-slate-100 font-semibold"
                                : "text-slate-300"
                            }`}
                          >
                            {entry.name}
                          </span>
                        </div>
                      </td>

                      <td className="py-2 px-3 text-right font-mono text-[11px] text-slate-400 tabular-nums">
                        {entry.isDir ? t.dirLabel : formatBytes(entry.size)}
                      </td>

                      {!isEmbeddedDrawer && (
                        <td className="py-2 px-3 font-mono text-[11px] text-slate-500 tabular-nums hidden md:table-cell">
                          {formatTimestamp(entry.modifiedUnix)}
                        </td>
                      )}

                      <td
                        className="py-1.5 px-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => handleDownloadEntry(entry, false)}
                            disabled={isTransferring}
                            title={t.downloadSaveAsTooltip}
                            className="flex items-center gap-1 rounded bg-slate-800 hover:bg-blue-600 px-2 py-1 text-[11px] text-slate-200 hover:text-white transition-colors"
                          >
                            <Download className="w-3 h-3" />
                            <span>{t.downloadBtn}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadEntry(entry, true)}
                            title={`${t.quickDownloadTooltip} (${downloadPath})`}
                            aria-label={`${t.quickDownloadTooltip} (${downloadPath})`}
                            disabled={isTransferring}
                            className="rounded bg-slate-800 hover:bg-slate-700 p-1 text-slate-300 transition-colors"
                          >
                            <HardDrive className="w-3 h-3" />
                          </button>
                          <ConfirmButton
                            onConfirm={() => handleDeleteEntry(entry)}
                            confirmLabel={t.confirmDeleteBtn}
                            title={`${t.deleteTooltip} ${entry.name}`}
                            ariaLabel={`${t.deleteTooltip} ${entry.name}`}
                            className="rounded bg-slate-800/60 hover:bg-red-500/20 p-1 text-slate-400 hover:text-red-300 transition-colors"
                            armedClassName="rounded bg-red-600 hover:bg-red-500 px-2 py-1 text-[11px] font-semibold text-white"
                          >
                            <Trash2 className="w-3 h-3" />
                          </ConfirmButton>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* Footer Info Bar */}
      <div className="h-7 border-t border-slate-800/80 bg-slate-925 px-3 text-[11px] text-slate-500 flex items-center justify-between shrink-0">
        <span className="font-mono tabular-nums">
          {t.totalItemsPrefix ? `${t.totalItemsPrefix} ` : ""}
          {filteredEntries.length} {t.totalItemsSuffix}
          {selectedEntries.length > 0 && (
            <span className="ml-2 text-blue-400 font-semibold">
              · {selectedEntries.length} {t.sftpSelectedCountSuffix}
            </span>
          )}
        </span>
        <span className="truncate">
          {t.quickDownloadDirLabel}<code className="font-mono text-slate-400">{downloadPath}</code>
        </span>
      </div>
    </div>
  );
};
