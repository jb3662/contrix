import React, { useEffect, useRef, useState } from "react";
import { Search, Server, Columns, Folder, Zap } from "lucide-react";
import { useRdpStore } from "../store/useRdpStore";
import { getTranslations } from "../i18n/translations";
import { ProtocolBadge, StatusDot, useFocusTrap } from "./ui";

export const CommandPalette: React.FC = () => {
  const {
    config,
    sessions,
    isCommandPaletteOpen,
    setCommandPaletteOpen,
    setActiveModal,
    openHost,
  } = useRdpStore();

  const t = getTranslations(config?.settings.language);

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the keyboard-selected row visible while arrowing through long lists.
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  useEffect(() => {
    if (isCommandPaletteOpen) {
      setQuery("");
      setSelectedIndex(0);
    }
  }, [isCommandPaletteOpen]);

  const dialogRef = useFocusTrap<HTMLDivElement>(isCommandPaletteOpen && Boolean(config));

  if (!isCommandPaletteOpen || !config) return null;

  const q = query.trim().toLowerCase();
  const filteredHosts = config.hosts.filter((h) => {
    if (!q) return true;
    return (
      h.name.toLowerCase().includes(q) ||
      h.host.toLowerCase().includes(q) ||
      h.notes.toLowerCase().includes(q)
    );
  });

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setCommandPaletteOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(filteredHosts.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filteredHosts[selectedIndex]) {
        openHost(filteredHosts[selectedIndex], { split: e.shiftKey, forceNew: e.ctrlKey });
        setCommandPaletteOpen(false);
      } else if (query.trim()) {
        setCommandPaletteOpen(false);
        setActiveModal({
          type: "quickConnect",
          initialAddress: query.trim(),
        });
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center bg-black/70 pt-20 p-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t.commandPalettePlaceholder}
        className="w-full max-w-xl rounded-xl border border-slate-800 bg-slate-925 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.6)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-slate-800/80 px-3.5 py-2.5">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder={t.commandPalettePlaceholder}
            aria-label={t.commandPalettePlaceholder}
            className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
          />
          <kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
            ESC
          </kbd>
        </div>

        <div ref={listRef} role="listbox" className="max-h-80 overflow-y-auto p-1.5 space-y-0.5">
          {filteredHosts.length === 0 ? (
            <div className="py-6 px-3 text-center space-y-3">
              <div className="text-xs text-slate-500">
                {t.noMatchingHosts} &ldquo;{query}&rdquo;
              </div>
              {query.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    setCommandPaletteOpen(false);
                    setActiveModal({
                      type: "quickConnect",
                      initialAddress: query.trim(),
                    });
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-semibold text-white transition-colors"
                >
                  <Zap className="w-3.5 h-3.5 text-amber-300" />
                  <span>
                    {t.quickConnectPaletteAction} <code className="font-mono">{query.trim()}</code>
                  </span>
                </button>
              )}
            </div>
          ) : (
            filteredHosts.map((host, idx) => {
              const folder = config.folders.find((f) => f.id === host.folderId);
              const isConnected = sessions.some(
                (s) => s.hostId === host.id && s.status === "connected"
              );
              const isSelected = idx === selectedIndex;

              return (
                <div
                  key={host.id}
                  data-index={idx}
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    openHost(host);
                    setCommandPaletteOpen(false);
                  }}
                  className={`flex items-center justify-between rounded-lg px-3 py-2 cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-blue-600/20 text-slate-100"
                      : "hover:bg-slate-800/60 text-slate-300"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <StatusDot status={isConnected ? "connected" : "idle"} />
                    <Server className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-slate-100">
                          {host.name}
                        </span>
                        <ProtocolBadge protocol={host.protocol} />
                        <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                          {host.host}:{host.port}
                        </span>
                        {folder && (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-400">
                            <Folder
                              className="w-3 h-3 shrink-0"
                              style={{ color: folder.color }}
                              fill="currentColor"
                              aria-hidden="true"
                            />
                            {folder.name}
                          </span>
                        )}
                      </div>
                      {host.notes && (
                        <div className="text-[11px] text-slate-500 truncate">
                          {host.notes}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openHost(host, { split: true });
                        setCommandPaletteOpen(false);
                      }}
                      title={t.openInSplitTooltip}
                      aria-label={t.openInSplitTooltip}
                      className="rounded-md bg-slate-800/80 hover:bg-slate-700 p-1.5 text-slate-300 transition-colors"
                    >
                      <Columns className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
