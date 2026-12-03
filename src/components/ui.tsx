import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FolderUp,
  Info,
  Loader2,
  Monitor,
  Pin,
  PinOff,
  Terminal,
} from "lucide-react";
import type { AppLanguage, HostProtocol, SnippetEntry } from "../types/rdp";
import { localizeSnippetName } from "../i18n/translations";

/* ---------------- Contrix Brand Logo (Concept D — Cursorless Architectural C + Chevron) ---------------- */

export const ContrixLogo: React.FC<{ className?: string }> = ({
  className = "w-7 h-7",
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 1024 1024"
    fill="none"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <defs>
      <linearGradient id="ctxBg" x1="120" y1="64" x2="904" y2="960" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#141B2D" />
        <stop offset="50%" stopColor="#0B0F19" />
        <stop offset="100%" stopColor="#05070C" />
      </linearGradient>
      <linearGradient id="ctxRim" x1="120" y1="64" x2="904" y2="960" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.45" />
        <stop offset="45%" stopColor="#475569" stopOpacity="0.22" />
        <stop offset="100%" stopColor="#1E293B" stopOpacity="0.45" />
      </linearGradient>
      <linearGradient id="ctxWhite" x1="216" y1="200" x2="760" y2="610" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="70%" stopColor="#F8FAFC" />
        <stop offset="100%" stopColor="#CBD5E1" />
      </linearGradient>
      <linearGradient id="ctxBlue" x1="216" y1="580" x2="808" y2="824" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#38BDF8" />
        <stop offset="52%" stopColor="#0EA5E9" />
        <stop offset="100%" stopColor="#2563EB" />
      </linearGradient>
      <linearGradient id="ctxChevTop" x1="468" y1="382" x2="712" y2="512" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="100%" stopColor="#7DD3FC" />
      </linearGradient>
      <linearGradient id="ctxChevBot" x1="468" y1="642" x2="712" y2="512" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#0284C7" />
        <stop offset="50%" stopColor="#0EA5E9" />
        <stop offset="100%" stopColor="#38BDF8" />
      </linearGradient>
    </defs>
    <rect x="48" y="48" width="928" height="928" rx="216" fill="url(#ctxBg)" />
    <rect x="52" y="52" width="920" height="920" rx="212" stroke="url(#ctxRim)" strokeWidth="10" />
    <path
      d="M 216 664 L 352 612 L 442 698 L 636 698 L 702 632 L 808 708 L 692 824 L 382 824 Z"
      fill="url(#ctxBlue)"
    />
    <path
      d="M 382 200 L 692 200 L 808 316 L 702 392 L 636 326 L 442 326 L 352 412 L 352 612 L 216 664 L 216 366 Z"
      fill="url(#ctxWhite)"
    />
    <path d="M 216 664 L 352 612 L 442 698 L 382 824 Z" fill="#0284C7" opacity="0.34" />
    <path d="M 468 578 L 586 512 L 712 512 L 524 644 Z" fill="url(#ctxChevBot)" />
    <path d="M 468 446 L 524 380 L 712 512 L 586 512 Z" fill="url(#ctxChevTop)" />
  </svg>
);

/* ---------------- Protocol badge & icon (RDP / SSH / SFTP) ---------------- */

const PROTOCOL_LABEL: Record<HostProtocol, string> = { rdp: "RDP", ssh: "SSH", sftp: "SFTP" };
const PROTOCOL_TOOLTIP: Record<HostProtocol, string> = {
  rdp: "RDP (Remote Desktop)",
  ssh: "SSH (Terminal)",
  sftp: "SFTP (File Transfer)",
};

/**
 * Neutral outlined monogram. Hue is reserved for connection status (StatusDot), so a protocol
 * label can never be mistaken for "connected" (green) or "connecting" (amber).
 */
export const ProtocolBadge: React.FC<{ protocol?: HostProtocol | string }> = ({ protocol }) => {
  const label = PROTOCOL_LABEL[(protocol as HostProtocol) in PROTOCOL_LABEL ? (protocol as HostProtocol) : "rdp"];
  return (
    <span className="inline-flex items-center rounded border border-slate-600 px-1 text-[10px] leading-4 font-mono font-semibold text-slate-300 shrink-0">
      {label}
    </span>
  );
};

/**
 * Compact protocol icon for the sidebar host tree: Monitor (RDP), Terminal (SSH), FolderUp (SFTP).
 * Kept neutral in color so connection status dots remain the sole color signal in the tree.
 */
export const ProtocolIcon: React.FC<{ protocol?: HostProtocol | string; className?: string }> = ({
  protocol,
  className = "w-3.5 h-3.5 text-slate-400",
}) => {
  const key: HostProtocol =
    (protocol as HostProtocol) in PROTOCOL_LABEL ? (protocol as HostProtocol) : "rdp";
  const title = PROTOCOL_TOOLTIP[key];
  return (
    <span
      title={title}
      aria-label={title}
      className="inline-flex items-center justify-center shrink-0"
    >
      {key === "ssh" ? (
        <Terminal className={className} aria-hidden="true" />
      ) : key === "sftp" ? (
        <FolderUp className={className} aria-hidden="true" />
      ) : (
        <Monitor className={className} aria-hidden="true" />
      )}
    </span>
  );
};

/* ---------------- Connection status dot ---------------- */

export type DotStatus = "connected" | "connecting" | "reconnecting" | "error" | "disconnected" | "idle";

const DOT_CLASS: Record<DotStatus, string> = {
  connected: "bg-emerald-400 ring-2 ring-emerald-400/20",
  connecting: "bg-amber-400 animate-pulse",
  reconnecting: "bg-amber-400 animate-pulse",
  error: "bg-red-400",
  // Clean remote close: neutral, matching the "Session ended" card (not a failure).
  disconnected: "bg-slate-500",
  // Host without a session.
  idle: "bg-slate-600",
};

/** The only place status hue is decided: emerald = live, amber = working, red = failed, grey = ended. */
export const StatusDot: React.FC<{ status: DotStatus; title?: string; className?: string }> = ({
  status,
  title,
  className = "",
}) => (
  <span
    title={title}
    aria-label={title}
    role={title ? "img" : undefined}
    className={`h-2 w-2 rounded-full shrink-0 ${DOT_CLASS[status]} ${className}`}
  />
);

/* ---------------- Dismiss on outside click / Escape ---------------- */

export function useDismiss<T extends HTMLElement>(open: boolean, onDismiss: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const handlePointer = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onDismiss();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open, onDismiss]);
  return ref;
}

/* ---------------- Context menu ---------------- */

export type ContextMenuItem =
  | {
      kind?: "item";
      id: string;
      label: string;
      icon?: React.ReactNode;
      shortcut?: string;
      disabled?: boolean;
      onSelect: () => void;
    }
  | { kind: "separator"; id: string };

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

const MENU_ITEM = '[role="menuitem"]:not([disabled])';

/**
 * Desktop-style right-click menu: opens at the pointer (or under the focused row for the
 * keyboard Menu key / Shift+F10), stays inside the window, arrow keys move, Escape returns focus
 * to the element that opened it. Closes on outside click, scroll, resize or window blur.
 */
export const ContextMenu: React.FC<ContextMenuState & { onClose: () => void; ariaLabel?: string }> = ({
  x,
  y,
  items,
  onClose,
  ariaLabel,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const [pos, setPos] = useState({ left: x, top: y });

  const close = useCallback(
    (restoreFocus: boolean) => {
      onClose();
      if (restoreFocus && opener && document.contains(opener)) opener.focus();
    },
    [onClose, opener]
  );

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4));
    const top = y + r.height > window.innerHeight - 4 ? Math.max(4, y - r.height) : y;
    setPos({ left, top });
    el.querySelector<HTMLButtonElement>(MENU_ITEM)?.focus();
  }, [x, y]);

  useEffect(() => {
    const isOutside = (target: EventTarget | null) => !ref.current?.contains(target as Node);
    const onPointer = (e: MouseEvent) => {
      if (isOutside(e.target)) close(false);
    };
    const onScroll = (e: Event) => {
      if (isOutside(e.target)) close(false);
    };
    const onWindowChange = () => close(false);
    document.addEventListener("mousedown", onPointer, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onWindowChange);
    window.addEventListener("resize", onWindowChange);
    return () => {
      document.removeEventListener("mousedown", onPointer, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onWindowChange);
      window.removeEventListener("resize", onWindowChange);
    };
  }, [close]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>(MENU_ITEM) ?? []);
    if (buttons.length === 0) return;
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (n: number) => {
      e.preventDefault();
      buttons[(n + buttons.length) % buttons.length].focus();
    };
    if (e.key === "ArrowDown") focusAt(i + 1);
    else if (e.key === "ArrowUp") focusAt(i - 1);
    else if (e.key === "Home") focusAt(0);
    else if (e.key === "End") focusAt(buttons.length - 1);
    else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-50 min-w-[200px] max-w-[320px] rounded-lg border border-slate-700/80 bg-slate-900 p-1 shadow-[0_8px_24px_-6px_rgba(0,0,0,0.5)] cursor-default"
    >
      {items.map((item) =>
        item.kind === "separator" ? (
          <div key={item.id} role="separator" className="my-1 h-px bg-slate-800" />
        ) : (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            onMouseEnter={(e) => e.currentTarget.focus()}
            onClick={() => {
              close(true);
              item.onSelect();
            }}
            className="flex w-full h-7 items-center gap-2.5 rounded px-2 text-left text-xs text-slate-200 cursor-default focus:bg-slate-800 focus:outline-none disabled:opacity-40"
          >
            <span className="flex w-4 shrink-0 items-center justify-center text-slate-400" aria-hidden="true">
              {item.icon}
            </span>
            <span className="flex-1 truncate">{item.label}</span>
            {item.shortcut && (
              <span className="ml-6 shrink-0 font-mono text-[11px] text-slate-400">{item.shortcut}</span>
            )}
          </button>
        )
      )}
    </div>
  );
};

/* ---------------- Dialog focus management ---------------- */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps Tab / Shift+Tab inside the dialog while it is open and returns focus to the element that
 * opened it when it closes. Attach the returned ref to the dialog container.
 */
export function useFocusTrap<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!active) return;
    const opener = document.activeElement as HTMLElement | null;
    const container = ref.current;
    // Respect an autoFocus field inside the dialog; otherwise focus the first control.
    if (container && !container.contains(document.activeElement)) {
      container.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    }

    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !ref.current) return;
      const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null
      );
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("keydown", handleKey);
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [active]);
  return ref;
}

/* ---------------- Pane toolbars ---------------- */

/** Base style for RDP / SSH pane toolbar buttons: never wraps or shrinks, so labels stay on one line. */
export const toolBtn =
  "flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-slate-100 transition-colors";

/**
 * Live width of an element. Pane toolbars use it instead of viewport breakpoints, because a split
 * pane can be narrow inside a wide window.
 */
export function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/* ---------------- Fullscreen auto-hide toolbar ---------------- */

const TOOLBAR_PIN_KEY = "contrix.fullscreenToolbarPinned";
const TOOLBAR_PIN_EVENT = "contrix:toolbar-pin";

const readToolbarPinned = (): boolean => {
  try {
    return localStorage.getItem(TOOLBAR_PIN_KEY) === "1";
  } catch {
    return false;
  }
};

/**
 * Fullscreen session toolbar that gets out of the way, like the mstsc connection bar.
 * While `active` (fullscreen) and not pinned, the toolbar floats over the top of the pane, so the
 * remote desktop / terminal never changes size when it slides in or out. It shows for 2s on entry,
 * reappears after the pointer rests 300ms on the top edge or keyboard focus enters it, and hides
 * 1s after the pointer leaves, unless a menu is open, it is hovered, or it has keyboard focus.
 * The pin choice is shared by all panes and remembered.
 */
export function useAutoHideToolbar(active: boolean, toolbarRef: React.RefObject<HTMLElement>) {
  const [pinned, setPinned] = useState(readToolbarPinned);
  const [shown, setShown] = useState(true);
  const hideTimer = useRef<number | null>(null);
  const showTimer = useRef<number | null>(null);
  const autoHide = active && !pinned;

  const clearTimers = useCallback(() => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    if (showTimer.current) window.clearTimeout(showTimer.current);
    hideTimer.current = null;
    showTimer.current = null;
  }, []);

  const scheduleHide = useCallback(
    (delay: number) => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      const check = () => {
        const el = toolbarRef.current;
        const focused = document.activeElement;
        const busy =
          el &&
          (el.matches(":hover") ||
            el.querySelector('[aria-expanded="true"]') ||
            el.querySelector(":focus-visible") ||
            (focused instanceof HTMLSelectElement && el.contains(focused)));
        if (busy) {
          hideTimer.current = window.setTimeout(check, 1000);
          return;
        }
        hideTimer.current = null;
        setShown(false);
      };
      hideTimer.current = window.setTimeout(check, delay);
    },
    [toolbarRef]
  );

  // Pin state is shared across panes (RDP and SSH, split left and right).
  useEffect(() => {
    const sync = () => setPinned(readToolbarPinned());
    window.addEventListener(TOOLBAR_PIN_EVENT, sync);
    return () => window.removeEventListener(TOOLBAR_PIN_EVENT, sync);
  }, []);

  useEffect(() => {
    clearTimers();
    setShown(true);
    if (autoHide) scheduleHide(2000);
    return clearTimers;
  }, [autoHide, clearTimers, scheduleHide]);

  const togglePinned = useCallback(() => {
    const next = !readToolbarPinned();
    try {
      localStorage.setItem(TOOLBAR_PIN_KEY, next ? "1" : "0");
    } catch {
      /* storage unavailable: the pin still applies for this session */
    }
    setPinned(next);
    window.dispatchEvent(new Event(TOOLBAR_PIN_EVENT));
  }, []);

  const reveal = () => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    setShown(true);
    scheduleHide(1000);
  };

  const toolbarHandlers = {
    onMouseEnter: () => {
      if (autoHide && hideTimer.current) window.clearTimeout(hideTimer.current);
    },
    onMouseLeave: () => {
      if (autoHide) scheduleHide(1000);
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      if (autoHide && e.target.matches(":focus-visible")) reveal();
    },
    onBlur: () => {
      if (autoHide) scheduleHide(1000);
    },
  };

  const toolbarClass = autoHide
    ? `absolute inset-x-0 top-0 z-30 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.6)] transition-transform duration-150 ease-out motion-reduce:transition-none ${
        shown ? "translate-y-0" : "-translate-y-full"
      }`
    : "";

  // Thin trigger strip on the top edge while the toolbar is tucked away.
  const hotZone =
    autoHide && !shown ? (
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 z-40 h-1"
        onMouseEnter={() => {
          showTimer.current = window.setTimeout(reveal, 300);
        }}
        onMouseLeave={() => {
          if (showTimer.current) window.clearTimeout(showTimer.current);
          showTimer.current = null;
        }}
      />
    ) : null;

  return { pinned, togglePinned, toolbarHandlers, toolbarClass, hotZone };
}

/** Pin toggle shown in fullscreen toolbars: pinned keeps the toolbar, unpinned auto-hides it. */
export const ToolbarPinButton: React.FC<{
  pinned: boolean;
  onToggle: () => void;
  pinLabel: string;
  unpinLabel: string;
}> = ({ pinned, onToggle, pinLabel, unpinLabel }) => (
  <button
    type="button"
    onClick={onToggle}
    aria-pressed={pinned}
    title={pinned ? unpinLabel : pinLabel}
    aria-label={pinned ? unpinLabel : pinLabel}
    className={`${toolBtn} ${pinned ? "bg-blue-600/20 !text-blue-300" : ""}`}
  >
    {pinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3 text-slate-400" />}
  </button>
);

/* ---------------- Snippet dropdown (RDP auto-type / SSH send) ---------------- */

export const SnippetMenu: React.FC<{
  label: string;
  header: string;
  emptyText: string;
  snippets: SnippetEntry[];
  language?: AppLanguage;
  onPick: (snippet: SnippetEntry, localizedName: string) => void;
  /** The pane toolbar decides from its own width (see useElementWidth). */
  showLabel?: boolean;
}> = ({ label, header, emptyText, snippets, language, onPick, showLabel = true }) => {
  const [open, setOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={`${toolBtn} font-medium ${open ? "bg-slate-800 !text-slate-100" : ""}`}
      >
        <Terminal className="w-3 h-3 text-slate-400" />
        {showLabel && <span>{label}</span>}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-1.5 w-72 rounded-xl border border-slate-700/80 bg-slate-900 p-1.5 shadow-[0_12px_32px_-8px_rgba(0,0,0,0.55)] z-30"
        >
          <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400 border-b border-slate-800 mb-1">
            {header}
          </div>
          {snippets.length === 0 ? (
            <div className="px-2.5 py-3 text-[11px] text-slate-500">{emptyText}</div>
          ) : (
            snippets.map((snip) => {
              const displayName = localizeSnippetName(snip, language);
              return (
                <button
                  key={snip.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onPick(snip, displayName);
                  }}
                  className="w-full text-left rounded-lg px-2.5 py-2 hover:bg-slate-800 focus-visible:bg-slate-800 transition-colors"
                >
                  <div className="text-xs font-medium text-slate-100">{displayName}</div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">{snip.command.trim()}</div>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

/* ---------------- Floating pane notice (does not shift the canvas / terminal) ---------------- */

export type NoticeTone = "info" | "busy" | "success" | "error";

export const PaneNotice: React.FC<{ message: string | null; tone?: NoticeTone }> = ({
  message,
  tone = "info",
}) => {
  if (!message) return null;
  const Icon =
    tone === "busy" ? Loader2 : tone === "success" ? CheckCircle2 : tone === "error" ? AlertTriangle : Info;
  const isError = tone === "error";
  return (
    <div className="pointer-events-none absolute inset-x-0 top-2 z-30 flex justify-center px-4">
      <div
        role={isError ? "alert" : "status"}
        aria-live={isError ? "assertive" : "polite"}
        className={`flex max-w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium text-white shadow-[0_8px_24px_-6px_rgba(0,0,0,0.5)] ${
          isError ? "bg-red-600" : "bg-blue-600"
        }`}
      >
        <Icon className={`w-3.5 h-3.5 shrink-0 ${tone === "busy" ? "animate-spin" : ""}`} />
        <span className={isError ? "break-words line-clamp-3" : "truncate"}>{message}</span>
      </div>
    </div>
  );
};

/* ---------------- Connection failure explanation ---------------- */

/**
 * Plain-language cause + next step for a failed connection, with the raw backend message tucked
 * into a collapsible "Details" so it is available for troubleshooting without leading the card.
 */
export const ConnectionErrorDetails: React.FC<{
  title?: string;
  hint: string;
  raw: string;
  detailsLabel: string;
}> = ({ title, hint, raw, detailsLabel }) => (
  <div className="mt-1.5">
    {title && <p className="text-xs font-semibold text-red-300">{title}</p>}
    <p className="mt-1 text-xs leading-relaxed text-slate-300">{hint}</p>
    {raw && (
      <details className="mt-2 group/details">
        <summary className="cursor-pointer select-none text-[11px] text-slate-400 hover:text-slate-200">
          {detailsLabel}
        </summary>
        <p className="mt-1.5 max-h-40 overflow-y-auto rounded-lg border border-red-500/20 bg-slate-950 p-2.5 font-mono text-[11px] text-red-300 break-words select-text">
          {raw}
        </p>
      </details>
    )}
  </div>
);

/* ---------------- Two-step destructive button ---------------- */

/**
 * First click arms the button (shows `confirmLabel`); a second click within 3 s runs `onConfirm`.
 * Prevents one-click data loss without a blocking modal.
 */
export const ConfirmButton: React.FC<{
  onConfirm: () => void | Promise<void>;
  confirmLabel: string;
  className: string;
  armedClassName: string;
  title?: string;
  ariaLabel?: string;
  disabled?: boolean;
  children: React.ReactNode;
}> = ({ onConfirm, confirmLabel, className, armedClassName, title, ariaLabel, disabled, children }) => {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <button
      type="button"
      disabled={disabled}
      title={armed ? confirmLabel : title}
      aria-label={armed ? confirmLabel : ariaLabel}
      onClick={(e) => {
        e.stopPropagation();
        if (armed) {
          setArmed(false);
          void onConfirm();
        } else {
          setArmed(true);
        }
      }}
      onBlur={() => setArmed(false)}
      className={armed ? armedClassName : className}
    >
      {armed ? confirmLabel : children}
    </button>
  );
};
