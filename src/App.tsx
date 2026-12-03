import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  Folder,
  FolderPlus,
  Play,
  Plus,
  Search,
  KeyRound,
  Settings,
  Terminal,
  Columns,
  ArrowLeftRight,
  X,
  Edit3,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronRight,
  ChevronDown,
  ClipboardCopy,
  CopyPlus,
  Sun,
  Moon,
  ExternalLink,
  Zap,
} from "lucide-react";
import { useRdpStore } from "./store/useRdpStore";
import { getTranslations } from "./i18n/translations";
import { RdpCanvasPane } from "./components/RdpCanvasPane";
import { SshTerminalPane } from "./components/SshTerminalPane";
import { SftpBrowserPane } from "./components/SftpBrowserPane";
import { CommandPalette } from "./components/CommandPalette";
import { Modals } from "./components/Modals";
import { setNativeWindowTheme, setNativeWindowTitle, tauriApi } from "./services/tauriBridge";
import {
  ConfirmButton,
  ContextMenu,
  ContrixLogo,
  ProtocolBadge,
  ProtocolIcon,
  StatusDot,
  type ContextMenuItem,
  type ContextMenuState,
} from "./components/ui";
import { useNativeAppBehavior } from "./hooks/useNativeAppBehavior";
import type { FolderEntry, HostEntry } from "./types/rdp";

type DragItem =
  | { kind: "host"; id: string }
  | { kind: "folder"; id: string };

/** Where the dragged item would land: before/after a sibling row, or inside a folder / the root. */
type DropTarget = {
  kind: "host" | "folder" | "root";
  id: string;
  position: "before" | "after" | "inside";
};

type TreeSelection = { kind: "host" | "folder"; id: string };

/** Default ports are implied; only a non-standard port is shown after the address. */
const formatHostAddress = (host: HostEntry): string => {
  const defaultPort = host.protocol === "ssh" || host.protocol === "sftp" ? 22 : 3389;
  return host.port && host.port !== defaultPort ? `${host.host}:${host.port}` : host.host;
};

const sameDropTarget =(a: DropTarget | null, b: DropTarget | null) =>
  a?.kind === b?.kind && a?.id === b?.id && a?.position === b?.position;

/** Pointer position within the row: top/bottom half, or top 25% / middle / bottom 25% when `allowInside`. */
const getDropPosition = (
  e: React.DragEvent<HTMLElement>,
  allowInside: boolean
): DropTarget["position"] => {
  const rect = e.currentTarget.getBoundingClientRect();
  const ratio = (e.clientY - rect.top) / Math.max(rect.height, 1);
  if (allowInside) {
    if (ratio < 0.25) return "before";
    if (ratio > 0.75) return "after";
    return "inside";
  }
  return ratio < 0.5 ? "before" : "after";
};

/** Thin insertion line shown above/below a row while dragging. */
const DropLine: React.FC<{ position: "before" | "after" }> = ({ position }) => (
  <div
    className={`pointer-events-none absolute left-1 right-1 h-0.5 rounded-full bg-blue-500 ${
      position === "before" ? "-top-px" : "-bottom-px"
    }`}
  />
);

/** Windows 11-style selection marker: short accent bar on the leading edge of the selected row. */
const SelectionBar: React.FC = () => (
  <span aria-hidden="true" className="pointer-events-none absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-full bg-blue-500" />
);

export const App: React.FC = () => {
  const {
    config,
    sessions,
    activeSessionId,
    splitSessionId,
    splitPair,
    focusedSplitPane,
    fullscreenSessionId,
    isNativeFullscreen,
    undockedHostId,
    searchQuery,
    selectedFolderId,
    setSelectedFolderId,
    bootstrap,
    setSearchQuery,
    setCommandPaletteOpen,
    setActiveModal,
    openHost,
    recentHostIds,
    activateSession,
    reorderSession,
    toggleSplitSession,
    setFocusedSplitPane,
    swapSplitSessions,
    undockSession,
    toggleFullscreenSession,
    closeSession,
    toggleLanguage,
    toggleTheme,
    moveHost,
    moveFolder,
  } = useRdpStore();

  const isImmersiveMode = Boolean(undockedHostId || isNativeFullscreen || fullscreenSessionId);

  const currentLang = config?.settings.language === "en" ? "en" : "zh-TW";
  const currentTheme = config?.settings.theme === "light" ? "light" : "dark";
  const t = getTranslations(currentLang);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", currentTheme);
    document.body.setAttribute("data-theme", currentTheme);
    void setNativeWindowTheme(currentTheme);
  }, [currentTheme]);

  // Window title names the session in focus ("Prod-DB-01 (RDP) — Contrix"), so each window is
  // identifiable in the taskbar and Alt+Tab. Undocked windows follow the same rule for their host.
  const activeTitleSession = sessions.find((s) => s.sessionId === activeSessionId) ?? sessions[0];
  const windowTitle = activeTitleSession
    ? `${activeTitleSession.hostName} (${activeTitleSession.protocol.toUpperCase()}) — Contrix`
    : "Contrix";
  useEffect(() => {
    void setNativeWindowTitle(windowTitle);
  }, [windowTitle]);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(268);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [splitRatio, setSplitRatio] = useState(50);
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const [isOverSplitDropzone, setIsOverSplitDropzone] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [dragItem, setDragItem] = useState<DragItem | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [tabDropTarget, setTabDropTarget] = useState<{
    sessionId: string;
    position: "before" | "after";
  } | null>(null);
  const hasSplit = Boolean(splitSessionId && splitSessionId !== activeSessionId);

  // Host tree: one selected row (the keyboard cursor / Tab stop) and an optional context menu.
  const [treeSelection, setTreeSelection] = useState<TreeSelection | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const treeRef = useRef<HTMLDivElement | null>(null);

  useNativeAppBehavior();

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Keep the tree selection on the host shown in the active tab, like an IDE's "reveal active file".
  const activeHostId = sessions.find((s) => s.sessionId === activeSessionId)?.hostId;
  useEffect(() => {
    if (activeHostId) setTreeSelection({ kind: "host", id: activeHostId });
  }, [activeHostId]);

  // Listen for re-dock events from undocked standalone session windows (main window only)
  useEffect(() => {
    if (undockedHostId) return;
    let dispose: (() => void) | null = null;
    void tauriApi.onRedockHost((hostId) => {
      const latestConfig = useRdpStore.getState().config;
      const targetHost = latestConfig?.hosts.find((h) => h.id === hostId);
      if (targetHost) {
        useRdpStore.getState().openHost(targetHost, { forceNew: true });
      }
    }).then((unlisten) => {
      dispose = unlisten;
    });
    return () => {
      if (dispose) dispose();
    };
  }, [undockedHostId]);

  // Global keyboard shortcuts: Ctrl+K (Command Palette), Ctrl+Shift+K (Quick Connect), Ctrl+\ (Toggle Sidebar), F11 (Toggle Fullscreen)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        void toggleFullscreenSession();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "k") {
        if (undockedHostId) return;
        e.preventDefault();
        setActiveModal({ type: "quickConnect" });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (undockedHostId) return;
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
        if (undockedHostId) return;
        e.preventDefault();
        setIsSidebarCollapsed((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [setActiveModal, setCommandPaletteOpen, toggleFullscreenSession, undockedHostId]);

  // Sidebar width drag resizer
  useEffect(() => {
    if (!isResizingSidebar) return;
    const handleMouseMove = (e: MouseEvent) => {
      const nextWidth = Math.max(210, Math.min(480, e.clientX));
      setSidebarWidth(nextWidth);
    };
    const handleMouseUp = () => {
      setIsResizingSidebar(false);
    };
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isResizingSidebar]);

  // Handle Side-by-Side Split Ratio Drag Resizing (25% - 75%)
  useEffect(() => {
    if (!isResizingSplit) return;

    const handleMouseMove = (e: MouseEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.min(75, Math.max(25, Math.round(pct * 10) / 10)));
    };

    const handleMouseUp = () => {
      setIsResizingSplit(false);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isResizingSplit]);

  const q = searchQuery.trim().toLowerCase();
  const matchesQuery = useCallback(
    (h: HostEntry) => {
      if (!q) return true;
      return (
        h.name.toLowerCase().includes(q) ||
        h.host.toLowerCase().includes(q) ||
        h.notes.toLowerCase().includes(q)
      );
    },
    [q]
  );

  // Check if candidateId is targetId or a descendant of targetId (prevents circular folder nesting)
  const isFolderDescendantOf = useCallback(
    (candidateId: string | null, targetId: string): boolean => {
      if (!config || !candidateId) return false;
      let curr: string | null = candidateId;
      let depth = 0;
      while (curr && depth < 25) {
        if (curr === targetId) return true;
        const found = config.folders.find((f) => f.id === curr);
        curr = found?.parentId || null;
        depth++;
      }
      return false;
    },
    [config]
  );

  // Count total matching hosts in a folder and all its subfolders
  const countSubtreeHosts = useCallback(
    (folderId: string): number => {
      if (!config) return 0;
      const directCount = config.hosts.filter(
        (h) => h.folderId === folderId && matchesQuery(h)
      ).length;
      const childFolders = config.folders.filter(
        (f) => (f.parentId || null) === folderId
      );
      return (
        directCount +
        childFolders.reduce((acc, child) => acc + countSubtreeHosts(child.id), 0)
      );
    },
    [config, matchesQuery]
  );

  const toggleFolderCollapse = (folderId: string) => {
    setCollapsedFolders((prev) => ({
      ...prev,
      [folderId]: !prev[folderId],
    }));
  };

  // Drag & Drop handlers
  const updateDropTarget = (next: DropTarget | null) => {
    setDropTarget((prev) => (sameDropTarget(prev, next) ? prev : next));
  };

  /** Next sibling after `id` in array (= display) order, or null when it is the last one. */
  const nextSiblingId = <T extends { id: string }>(siblings: T[], id: string): string | null => {
    const idx = siblings.findIndex((s) => s.id === id);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1].id : null;
  };

  /** Whether the dragged folder may be dropped on `target` without nesting it inside itself. */
  const isValidFolderDrop = (target: DropTarget): boolean => {
    if (!config || dragItem?.kind !== "folder") return true;
    if (target.kind === "root") return true;
    if (target.kind !== "folder") return false;
    if (target.position === "inside") {
      return !isFolderDescendantOf(target.id, dragItem.id);
    }
    const targetFolder = config.folders.find((f) => f.id === target.id);
    return !isFolderDescendantOf(targetFolder?.parentId || null, dragItem.id);
  };

  const handleDrop = async (target: DropTarget) => {
    setDropTarget(null);
    const item = dragItem;
    setDragItem(null);
    if (!config || !item) return;

    if (item.kind === "host") {
      if (target.kind === "folder") {
        setCollapsedFolders((prev) => ({ ...prev, [target.id]: false }));
        await moveHost(item.id, target.id, null);
      } else if (target.kind === "host") {
        const targetHost = config.hosts.find((h) => h.id === target.id);
        if (!targetHost) return;
        const siblings = config.hosts.filter((h) => h.folderId === targetHost.folderId);
        const beforeId = target.position === "before" ? targetHost.id : nextSiblingId(siblings, targetHost.id);
        await moveHost(item.id, targetHost.folderId, beforeId);
      }
      return;
    }

    if (!isValidFolderDrop(target)) return;
    if (target.kind === "root") {
      await moveFolder(item.id, null, null);
    } else if (target.kind === "folder" && target.position === "inside") {
      setCollapsedFolders((prev) => ({ ...prev, [target.id]: false }));
      await moveFolder(item.id, target.id, null);
    } else if (target.kind === "folder") {
      const targetFolder = config.folders.find((f) => f.id === target.id);
      if (!targetFolder) return;
      const parentId = targetFolder.parentId || null;
      const siblings = config.folders.filter((f) => (f.parentId || null) === parentId);
      const beforeId = target.position === "before" ? targetFolder.id : nextSiblingId(siblings, targetFolder.id);
      await moveFolder(item.id, parentId, beforeId);
    }
  };

  const clearDropTargetOnLeave = (e: React.DragEvent<HTMLElement>, id: string) => {
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDropTarget((prev) => (prev?.id === id ? null : prev));
  };

  // Resolve effective credential for a folder (walking up parent folders)
  const resolveFolderCredential = useCallback(
    (folderId: string | null | undefined) => {
      if (!config || !folderId) return null;
      let curr: string | null = folderId;
      let depth = 0;
      while (curr && depth < 25) {
        const folder = config.folders.find((f) => f.id === curr);
        if (!folder) break;
        if (folder.defaultCredentialId) {
          const cred = config.credentials.find(
            (c) => c.id === folder.defaultCredentialId
          );
          if (cred) {
            return {
              cred,
              fromFolderName: folder.name,
              isDirect: folder.id === folderId,
            };
          }
        }
        curr = folder.parentId || null;
        depth++;
      }
      return null;
    },
    [config]
  );

  /* ---------------- Host tree: selection, keyboard, context menus ---------------- */

  const selectTreeItem = (kind: TreeSelection["kind"], id: string, folderId: string | null) => {
    setTreeSelection({ kind, id });
    // New hosts created from the header button land in the selected row's folder.
    if (folderId) setSelectedFolderId(folderId);
  };

  /** True when `folderId` and all of its ancestors are expanded, i.e. its children are rendered. */
  const isFolderPathOpen = (folderId: string | null | undefined): boolean => {
    if (q) return true;
    let curr: string | null = folderId || null;
    let depth = 0;
    while (curr && depth < 25) {
      if (collapsedFolders[curr]) return false;
      curr = config?.folders.find((f) => f.id === curr)?.parentId || null;
      depth++;
    }
    return true;
  };

  const copyHostAddress = (host: HostEntry) => {
    void navigator.clipboard?.writeText(formatHostAddress(host)).catch(() => undefined);
  };

  const openHostMenu = (host: HostEntry, x: number, y: number) => {
    const items: ContextMenuItem[] = [
      {
        id: "connect",
        label: t.ctxConnect,
        icon: <Play className="w-3.5 h-3.5" />,
        shortcut: "Enter",
        onSelect: () => openHost(host, { forceNew: host.protocol === "ssh" }),
      },
      {
        id: "split",
        label: t.ctxOpenInSplit,
        icon: <Columns className="w-3.5 h-3.5" />,
        shortcut: "Shift+Enter",
        onSelect: () => openHost(host, { split: true }),
      },
      // SSH "Connect" already opens a fresh terminal every time.
      ...(host.protocol === "ssh"
        ? []
        : [
            {
              id: "new",
              label: t.ctxNewConnection,
              icon: <Plus className="w-3.5 h-3.5" />,
              shortcut: "Ctrl+Enter",
              onSelect: () => openHost(host, { forceNew: true }),
            },
          ]),
      { kind: "separator", id: "sep1" },
      {
        id: "copy",
        label: t.ctxCopyAddress,
        icon: <ClipboardCopy className="w-3.5 h-3.5" />,
        onSelect: () => copyHostAddress(host),
      },
      {
        id: "duplicate",
        label: t.ctxDuplicateHost,
        icon: <CopyPlus className="w-3.5 h-3.5" />,
        onSelect: () => setActiveModal({ type: "host", host, isDuplicate: true }),
      },
      {
        id: "edit",
        label: t.ctxEditHost,
        icon: <Edit3 className="w-3.5 h-3.5" />,
        shortcut: "F2",
        onSelect: () => setActiveModal({ type: "host", host }),
      },
    ];
    setContextMenu({ x, y, items });
  };

  const openFolderMenu = (folder: FolderEntry, x: number, y: number) => {
    const isCollapsed = !q && Boolean(collapsedFolders[folder.id]);
    const items: ContextMenuItem[] = [
      {
        id: "addHost",
        label: t.ctxAddHostHere,
        icon: <Plus className="w-3.5 h-3.5" />,
        onSelect: () => setActiveModal({ type: "host", defaultFolderId: folder.id }),
      },
      {
        id: "addFolder",
        label: t.ctxAddSubfolder,
        icon: <FolderPlus className="w-3.5 h-3.5" />,
        onSelect: () => setActiveModal({ type: "folder", defaultParentId: folder.id }),
      },
      { kind: "separator", id: "sep1" },
      ...(q
        ? []
        : [
            {
              id: "toggle",
              label: isCollapsed ? t.ctxExpand : t.ctxCollapse,
              icon: isCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              ),
              shortcut: isCollapsed ? "→" : "←",
              onSelect: () => toggleFolderCollapse(folder.id),
            },
          ]),
      {
        id: "edit",
        label: t.ctxEditFolder,
        icon: <Edit3 className="w-3.5 h-3.5" />,
        shortcut: "F2",
        onSelect: () => setActiveModal({ type: "folder", folder }),
      },
    ];
    setContextMenu({ x, y, items });
  };

  /** Right-click on the empty tree area. */
  const openTreeBackgroundMenu = (x: number, y: number) => {
    setContextMenu({
      x,
      y,
      items: [
        {
          id: "addFolder",
          label: t.ctxAddFolder,
          icon: <FolderPlus className="w-3.5 h-3.5" />,
          onSelect: () => setActiveModal({ type: "folder", defaultParentId: null }),
        },
      ],
    });
  };

  /** Opens the menu for a tree row element (used by the Menu key / Shift+F10). */
  const openMenuForTreeElement = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + 24;
    const y = rect.bottom;
    if (el.dataset.kind === "host") {
      const host = config?.hosts.find((h) => h.id === el.dataset.id);
      if (host) openHostMenu(host, x, y);
    } else {
      const folder = config?.folders.find((f) => f.id === el.dataset.id);
      if (folder) openFolderMenu(folder, x, y);
    }
  };

  /**
   * Native tree keyboard model over the rendered rows (DOM order = visual order):
   * ↑↓ Home End move, ← collapses or goes to the parent, → expands or enters, Enter opens,
   * F2 edits, Menu / Shift+F10 opens the context menu.
   */
  const handleTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const current = target.closest<HTMLElement>("[data-tree-item]");
    if (!current || !treeRef.current) return;
    const onRow = target === current;
    const items = Array.from(treeRef.current.querySelectorAll<HTMLElement>("[data-tree-item]"));
    const idx = items.indexOf(current);
    const kind = current.dataset.kind as TreeSelection["kind"];
    const id = current.dataset.id ?? "";
    const isExpanded = current.dataset.expanded === "true";

    const moveTo = (el: HTMLElement | undefined) => {
      e.preventDefault();
      if (!el) return;
      el.focus();
      const elKind = el.dataset.kind as TreeSelection["kind"];
      const elId = el.dataset.id ?? "";
      selectTreeItem(elKind, elId, elKind === "folder" ? elId : el.dataset.parent || null);
    };

    switch (e.key) {
      case "ArrowDown":
        moveTo(items[idx + 1]);
        return;
      case "ArrowUp":
        moveTo(items[idx - 1]);
        return;
      case "Home":
        moveTo(items[0]);
        return;
      case "End":
        moveTo(items[items.length - 1]);
        return;
      case "ArrowRight":
        if (kind !== "folder") return;
        e.preventDefault();
        if (!isExpanded) {
          if (!q) toggleFolderCollapse(id);
        } else if (items[idx + 1]?.dataset.parent === id) {
          moveTo(items[idx + 1]);
        }
        return;
      case "ArrowLeft":
        e.preventDefault();
        if (kind === "folder" && isExpanded && !q) {
          toggleFolderCollapse(id);
        } else {
          moveTo(items.find((el) => el.dataset.kind === "folder" && el.dataset.id === current.dataset.parent));
        }
        return;
      case "Enter": {
        if (!onRow) return;
        e.preventDefault();
        if (kind === "folder") {
          if (!q) toggleFolderCollapse(id);
          return;
        }
        const host = config?.hosts.find((h) => h.id === id);
        if (host) {
          openHost(host, { split: e.shiftKey, forceNew: host.protocol === "ssh" || e.ctrlKey });
        }
        return;
      }
      case " ":
        if (onRow) e.preventDefault();
        return;
      case "F2": {
        e.preventDefault();
        if (kind === "folder") {
          const folder = config?.folders.find((f) => f.id === id);
          if (folder) setActiveModal({ type: "folder", folder });
        } else {
          const host = config?.hosts.find((h) => h.id === id);
          if (host) setActiveModal({ type: "host", host });
        }
        return;
      }
      case "ContextMenu":
        e.preventDefault();
        openMenuForTreeElement(current);
        return;
      case "F10":
        if (e.shiftKey) {
          e.preventDefault();
          openMenuForTreeElement(current);
        }
        return;
    }
  };

  // Recursive multi-level folder & host renderer
  const renderFolderNode = (folder: FolderEntry, depth: number): React.ReactNode => {
    if (!config) return null;

    const childFolders = config.folders.filter(
      (f) => (f.parentId || null) === folder.id
    );
    const directHosts = config.hosts
      .filter((h) => h.folderId === folder.id)
      .filter(matchesQuery);

    const totalMatchingInSubtree = countSubtreeHosts(folder.id);
    if (q && totalMatchingInSubtree === 0) return null;

    const isCollapsed = q ? false : Boolean(collapsedFolders[folder.id]);
    const effectiveFolderCred = resolveFolderCredential(folder.id);
    const folderDrop =
      dropTarget?.kind === "folder" && dropTarget.id === folder.id ? dropTarget.position : null;
    const isDragOver = folderDrop === "inside";
    const isBeingDragged =
      dragItem?.kind === "folder" && dragItem.id === folder.id;
    const isFolderSelected = treeSelection?.kind === "folder" && treeSelection.id === folder.id;
    const folderTooltip = [
      folder.name,
      effectiveFolderCred
        ? effectiveFolderCred.isDirect
          ? `${t.inheritedCredTooltip}: ${effectiveFolderCred.cred.name} (${effectiveFolderCred.cred.username})`
          : `${t.inheritedCredTooltip} (${effectiveFolderCred.fromFolderName}): ${effectiveFolderCred.cred.name} (${effectiveFolderCred.cred.username})`
        : null,
    ]
      .filter(Boolean)
      .join("\n");

    return (
      <div key={folder.id} role="none" className={isBeingDragged ? "opacity-40" : ""}>
        {/* Folder row: whole row toggles (like a desktop tree); actions live in the context menu */}
        <div
          data-tree-item
          data-kind="folder"
          data-id={folder.id}
          data-parent={folder.parentId || ""}
          data-expanded={!isCollapsed}
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={!isCollapsed}
          aria-selected={isFolderSelected}
          tabIndex={tabStopKey === `folder:${folder.id}` ? 0 : -1}
          title={folderTooltip}
          draggable
          onDragStart={(e) => {
            e.stopPropagation();
            setDragItem({ kind: "folder", id: folder.id });
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => {
            setDragItem(null);
            setDropTarget(null);
          }}
          onDragOver={(e) => {
            if (!dragItem) return;
            e.preventDefault();
            e.stopPropagation();
            // Hosts always go inside; folders can also be placed before/after this folder.
            const target: DropTarget = {
              kind: "folder",
              id: folder.id,
              position: dragItem.kind === "host" ? "inside" : getDropPosition(e, true),
            };
            if (!isValidFolderDrop(target)) {
              e.dataTransfer.dropEffect = "none";
              updateDropTarget(null);
              return;
            }
            e.dataTransfer.dropEffect = "move";
            updateDropTarget(target);
          }}
          onDragLeave={(e) => clearDropTargetOnLeave(e, folder.id)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (dropTarget?.kind === "folder" && dropTarget.id === folder.id) {
              void handleDrop(dropTarget);
            } else {
              setDropTarget(null);
              setDragItem(null);
            }
          }}
          onClick={() => {
            selectTreeItem("folder", folder.id, folder.id);
            if (!q) toggleFolderCollapse(folder.id);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            selectTreeItem("folder", folder.id, folder.id);
            e.currentTarget.focus();
            openFolderMenu(folder, e.clientX, e.clientY);
          }}
          className={`relative flex h-7 items-center gap-1 rounded px-1 cursor-default focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-blue-500/60 ${
            isDragOver
              ? "bg-blue-600/20 ring-1 ring-blue-500 text-blue-200"
              : isFolderSelected
              ? "bg-slate-800/80"
              : "hover:bg-slate-800/45"
          }`}
        >
          {isFolderSelected && !isDragOver && <SelectionBar />}
          {(folderDrop === "before" || folderDrop === "after") && <DropLine position={folderDrop} />}
          <span className="flex w-3.5 shrink-0 items-center justify-center text-slate-500" aria-hidden="true">
            {isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </span>
          {/* Folder colour lives on a solid folder glyph, never a round dot: dots are reserved for
              host status. */}
          <Folder
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: folder.color }}
            fill="currentColor"
            aria-hidden="true"
          />
          <span className="ml-1 min-w-0 truncate text-[11px] font-semibold tracking-wide text-slate-300">
            {folder.name}
          </span>
          <span className="ml-0.5 shrink-0 text-[11px] font-mono text-slate-500 tabular-nums">
            {totalMatchingInSubtree}
          </span>
        </div>

        {/* Children, indented 12px per level; the guide line runs under the parent's chevron */}
        {!isCollapsed && (
          <div role="group" className="ml-[10px] pl-px border-l border-slate-800/80">
            {childFolders.map((sub) => renderFolderNode(sub, depth + 1))}

            {directHosts.map((host) => {
              const hostSessions = sessions.filter((s) => s.hostId === host.id);
              const isConnected = hostSessions.some((s) => s.status === "connected");
              const isConnecting = hostSessions.some(
                (s) => s.status === "connecting" || s.status === "reconnecting"
              );
              const hasError = hostSessions.some((s) => s.status === "error");
              const dotStatus = isConnected
                ? "connected"
                : isConnecting
                ? "connecting"
                : hasError
                ? "error"
                : null;
              const isHostSelected = treeSelection?.kind === "host" && treeSelection.id === host.id;
              const isHostDragged = dragItem?.kind === "host" && dragItem.id === host.id;
              const hostDrop =
                dropTarget?.kind === "host" && dropTarget.id === host.id ? dropTarget.position : null;
              const protoLabel = (host.protocol || "rdp").toUpperCase();
              const address = formatHostAddress(host);
              const statusText = isConnected
                ? t.statusConnected
                : isConnecting
                ? t.statusConnecting
                : t.statusDisconnected;
              const hostTooltip = [
                host.name,
                `${protoLabel} · ${host.host}:${host.port}`,
                host.notes?.trim() ? host.notes.trim() : null,
                statusText,
              ]
                .filter(Boolean)
                .join("\n");

              return (
                <div
                  key={host.id}
                  data-tree-item
                  data-kind="host"
                  data-id={host.id}
                  data-parent={folder.id}
                  role="treeitem"
                  aria-level={depth + 2}
                  aria-selected={isHostSelected}
                  aria-label={`${host.name} ${address}`}
                  tabIndex={tabStopKey === `host:${host.id}` ? 0 : -1}
                  title={hostTooltip}
                  draggable
                  onDragStart={(e) => {
                    e.stopPropagation();
                    setDragItem({ kind: "host", id: host.id });
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => {
                    setDragItem(null);
                    setDropTarget(null);
                  }}
                  onDragOver={(e) => {
                    if (!dragItem) return;
                    e.preventDefault();
                    e.stopPropagation();
                    // Hosts are placed before/after this host; a dragged folder goes into this host's folder.
                    const target: DropTarget =
                      dragItem.kind === "host"
                        ? { kind: "host", id: host.id, position: getDropPosition(e, false) }
                        : { kind: "folder", id: folder.id, position: "inside" };
                    if (!isValidFolderDrop(target)) {
                      e.dataTransfer.dropEffect = "none";
                      updateDropTarget(null);
                      return;
                    }
                    e.dataTransfer.dropEffect = "move";
                    updateDropTarget(target);
                  }}
                  onDragLeave={(e) => clearDropTargetOnLeave(e, host.id)}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dropTarget) {
                      void handleDrop(dropTarget);
                    } else {
                      setDragItem(null);
                    }
                  }}
                  onClick={() => {
                    selectTreeItem("host", host.id, folder.id);
                    // A host with open tabs: each click cycles to its next tab.
                    if (hostSessions.length > 0) {
                      const curIdx = hostSessions.findIndex((s) => s.sessionId === activeSessionId);
                      activateSession(hostSessions[(curIdx + 1) % hostSessions.length].sessionId);
                    }
                  }}
                  onDoubleClick={(e) => {
                    openHost(host, { forceNew: host.protocol === "ssh" || e.ctrlKey });
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    selectTreeItem("host", host.id, folder.id);
                    e.currentTarget.focus();
                    openHostMenu(host, e.clientX, e.clientY);
                  }}
                  className={`relative group flex h-7 items-center gap-1 rounded px-1 cursor-default focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-blue-500/60 ${
                    isHostDragged ? "opacity-40" : ""
                  } ${
                    isHostSelected
                      ? "bg-slate-800/80 text-slate-100"
                      : hostSessions.length > 0
                      ? "text-slate-100 hover:bg-slate-800/45"
                      : "text-slate-300 hover:bg-slate-800/45"
                  }`}
                >
                  {isHostSelected && <SelectionBar />}
                  {hostDrop && hostDrop !== "inside" && <DropLine position={hostDrop} />}
                  {/* Status sits in the chevron column so host and folder glyphs line up; idle hosts
                      show nothing, which makes the live ones stand out. */}
                  <span className="flex w-3.5 shrink-0 items-center justify-center">
                    {dotStatus && <StatusDot status={dotStatus} title={statusText} />}
                  </span>
                  <ProtocolIcon protocol={host.protocol} />
                  <span className="ml-1 min-w-0 truncate text-xs font-medium">{host.name}</span>
                  {hostSessions.length > 1 && (
                    <span className="shrink-0 rounded border border-slate-600 px-1 text-[9px] leading-3.5 font-mono font-semibold text-slate-300">
                      ×{hostSessions.length}
                    </span>
                  )}
                  {/* Address yields space first (shrink-[999]) so the name keeps priority */}
                  <span className="ml-auto min-w-0 shrink-[999] truncate pl-2 text-[11px] font-mono text-slate-400 tabular-nums">
                    {address}
                  </span>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      openHost(host, { forceNew: host.protocol === "ssh" || e.ctrlKey });
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    title={
                      host.protocol === "ssh" && isConnected
                        ? t.newSshTabTooltip
                        : isConnected
                        ? t.statusConnected
                        : t.connectBtn
                    }
                    aria-label={`${t.connectBtn} ${host.name}`}
                    className="hidden group-hover:flex group-focus-within:flex shrink-0 rounded p-0.5 text-blue-400 cursor-default hover:bg-blue-600/20 hover:text-blue-300"
                  >
                    <Play className="w-3.5 h-3.5" fill="currentColor" />
                  </button>
                </div>
              );
            })}

            {childFolders.length === 0 && directHosts.length === 0 && (
              <div className="flex h-7 items-center pl-6 text-[11px] text-slate-500">
                {t.emptyFolderHint}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  // Recently opened hosts for the welcome screen (skip hosts deleted since)
  const recentHosts = (config ? recentHostIds : [])
    .map((id) => config?.hosts.find((h) => h.id === id))
    .filter((h): h is HostEntry => Boolean(h))
    .slice(0, 6);

  // Top-level root folders (parentId === null or parentId doesn't exist)
  const rootFolders =
    config?.folders.filter(
      (f) =>
        !f.parentId || !config.folders.some((parent) => parent.id === f.parentId)
    ) || [];

  // Roving tab stop: the tree is a single Tab stop on the selected row, or the first root folder
  // when the selection is hidden (collapsed parent, filtered out, deleted).
  const isSelectionVisible = (() => {
    if (!config || !treeSelection) return false;
    if (treeSelection.kind === "host") {
      const h = config.hosts.find((x) => x.id === treeSelection.id);
      return Boolean(
        h && matchesQuery(h) && config.folders.some((f) => f.id === h.folderId) && isFolderPathOpen(h.folderId)
      );
    }
    const f = config.folders.find((x) => x.id === treeSelection.id);
    if (!f || (q && countSubtreeHosts(f.id) === 0)) return false;
    const hasParent = Boolean(f.parentId && config.folders.some((p) => p.id === f.parentId));
    return hasParent ? isFolderPathOpen(f.parentId) : true;
  })();
  const firstVisibleRoot = rootFolders.find((f) => !q || countSubtreeHosts(f.id) > 0);
  const tabStopKey =
    isSelectionVisible && treeSelection
      ? `${treeSelection.kind}:${treeSelection.id}`
      : firstVisibleRoot
      ? `folder:${firstVisibleRoot.id}`
      : null;

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden select-none">
      <CommandPalette />
      <Modals />
      {contextMenu && (
        <ContextMenu
          key={`${contextMenu.x},${contextMenu.y}`}
          {...contextMenu}
          ariaLabel={t.contextMenuLabel}
          onClose={closeContextMenu}
        />
      )}

      {/* Main Split Workspace — extends to full window height with no redundant top title bar */}
      <div className="flex flex-1 min-h-0">
        {/* Left Collapsible & Resizable Host Navigator — hidden in undocked or fullscreen mode */}
        {!isImmersiveMode && (
        <aside
          style={{ width: isSidebarCollapsed ? 0 : sidebarWidth }}
          className={`relative bg-slate-925 flex flex-col shrink-0 overflow-hidden ${
            isResizingSidebar ? "" : "transition-[width,opacity] duration-150 ease-out"
          } ${
            isSidebarCollapsed
              ? "border-r-0 opacity-0 pointer-events-none"
              : "border-r border-slate-800/80 opacity-100"
          }`}
        >
          {/* Sidebar Filter & Primary Actions */}
          <div className="p-2 border-b border-slate-800/70 flex items-center gap-1">
            <button
              type="button"
              onClick={() => setIsSidebarCollapsed(true)}
              title={t.collapseSidebar}
              aria-label={t.collapseSidebar}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
            >
              <PanelLeftClose className="w-3.5 h-3.5" />
            </button>

            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    searchQuery.trim() &&
                    rootFolders.every((f) => countSubtreeHosts(f.id) === 0)
                  ) {
                    e.preventDefault();
                    setActiveModal({
                      type: "quickConnect",
                      initialAddress: searchQuery.trim(),
                    });
                  }
                }}
                placeholder={t.filterHostsPlaceholder}
                className={`w-full h-7 rounded-md border border-slate-800 bg-slate-950 pl-7 text-xs text-slate-200 placeholder-slate-500 focus:border-blue-500 focus:outline-none ${
                  !searchQuery && sidebarWidth >= 285 ? "pr-11" : "pr-6"
                }`}
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label={t.clearSearchLabel}
                  title={t.clearSearchLabel}
                  className="absolute right-1.5 top-2 text-slate-500 hover:text-slate-300"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : sidebarWidth >= 285 ? (
                <kbd
                  onClick={() => setCommandPaletteOpen(true)}
                  title={t.quickLauncherLabel}
                  className="cursor-pointer absolute right-1.5 top-1.5 rounded bg-slate-800/80 hover:bg-slate-700 px-1 py-0.5 text-[9px] font-mono text-slate-400 transition-colors"
                >
                  Ctrl K
                </kbd>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => setActiveModal({ type: "quickConnect" })}
              title={t.quickConnectTooltip}
              aria-label={t.quickConnectBtn}
              className="flex items-center justify-center h-7 w-7 shrink-0 rounded-md text-slate-400 hover:bg-slate-800 hover:text-amber-400 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <Zap className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveModal({
                  type: "host",
                  defaultFolderId: selectedFolderId || undefined,
                })
              }
              title={t.addHost}
              aria-label={t.addHost}
              className="flex items-center justify-center h-7 w-7 shrink-0 rounded-md text-slate-400 hover:bg-slate-800 hover:text-blue-400 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                setActiveModal({ type: "folder", defaultParentId: null })
              }
              title={t.addFolderTooltip}
              aria-label={t.addFolder}
              className="flex items-center justify-center h-7 w-7 shrink-0 rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <FolderPlus className="w-4 h-4" />
            </button>
          </div>

          {/* Root Dropzone (Visible when dragging a subfolder to promote it to root level) */}
          {dragItem?.kind === "folder" && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                updateDropTarget({ kind: "root", id: "__ROOT__", position: "inside" });
              }}
              onDragLeave={(e) => clearDropTargetOnLeave(e, "__ROOT__")}
              onDrop={(e) => {
                e.preventDefault();
                void handleDrop({ kind: "root", id: "__ROOT__", position: "inside" });
              }}
              className={`mx-2 mt-2 rounded-md border border-dashed px-2.5 py-1.5 text-center text-[11px] transition-colors ${
                dropTarget?.kind === "root"
                  ? "border-blue-500 bg-blue-600/20 text-blue-200 font-medium"
                  : "border-slate-700 bg-slate-900/60 text-slate-400"
              }`}
            >
              {t.dropToRootPrompt}
            </div>
          )}

          {/* Multi-Level Hierarchical Folder & Host Tree */}
          <div
            ref={treeRef}
            role="tree"
            aria-label={t.hostTreeLabel}
            onKeyDown={handleTreeKeyDown}
            onContextMenu={(e) => {
              // Rows stop propagation, so this only fires on the empty area of the tree.
              e.preventDefault();
              if (config) openTreeBackgroundMenu(e.clientX, e.clientY);
            }}
            className="flex-1 overflow-y-auto py-1.5 px-1.5 space-y-1"
          >
            {rootFolders.length === 0 ? (
              <div className="px-3 py-8 text-center">
                <p className="text-xs font-medium text-slate-300">{t.noFoldersTitle}</p>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{t.noFoldersHint}</p>
                <button
                  type="button"
                  onClick={() => setActiveModal({ type: "folder", defaultParentId: null })}
                  className="mt-3 inline-flex items-center gap-1.5 h-7 rounded-md border border-slate-800 bg-slate-900 hover:bg-slate-800 px-2.5 text-xs font-medium text-slate-200 transition-colors"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-slate-400" />
                  {t.addFolder}
                </button>
              </div>
            ) : q && rootFolders.every((f) => countSubtreeHosts(f.id) === 0) ? (
              <div className="px-3 py-6 text-center space-y-2.5">
                <p className="text-[11px] text-slate-500">
                  {t.noMatchingHosts}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setActiveModal({
                      type: "quickConnect",
                      initialAddress: searchQuery.trim(),
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-600/15 hover:bg-blue-600/25 px-2.5 py-1.5 text-xs font-medium text-blue-300 transition-colors"
                >
                  <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate max-w-[180px]">
                    {t.quickConnectPaletteAction}{" "}
                    <span className="font-mono font-semibold text-slate-100">
                      {searchQuery.trim()}
                    </span>
                  </span>
                </button>
              </div>
            ) : (
              rootFolders.map((folder) => renderFolderNode(folder, 0))
            )}
          </div>

          {/* Sidebar Bottom Utility Footer (Credentials, Language, Theme, Settings) */}
          <div className="h-9 border-t border-slate-800/80 bg-slate-950/60 px-2 flex items-center justify-between gap-1 shrink-0">
            <div className="flex items-center gap-0.5 min-w-0">
              <button
                type="button"
                onClick={() => setActiveModal({ type: "credentials" })}
                title={t.credentialsVault}
                className="flex items-center gap-1.5 h-7 rounded-md px-2 text-xs font-medium text-slate-300 hover:bg-slate-800/80 hover:text-slate-100 transition-colors min-w-0"
              >
                <KeyRound className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                {sidebarWidth >= 220 && (
                  <span className="truncate">{t.credentialsVault}</span>
                )}
                <span className="font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
                  {config?.credentials.length || 0}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={toggleLanguage}
                title={currentLang === "en" ? t.switchToChinese : t.switchToEnglish}
                aria-label={currentLang === "en" ? t.switchToChinese : t.switchToEnglish}
                className="flex items-center justify-center h-7 px-1.5 rounded-md text-[11px] font-mono font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
              >
                {currentLang === "en" ? "EN" : "中"}
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                title={
                  currentTheme === "light"
                    ? t.switchToDarkTheme
                    : t.switchToLightTheme
                }
                aria-label={
                  currentTheme === "light"
                    ? t.switchToDarkTheme
                    : t.switchToLightTheme
                }
                className="flex items-center justify-center h-7 w-7 rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
              >
                {currentTheme === "light" ? (
                  <Sun className="w-3.5 h-3.5" />
                ) : (
                  <Moon className="w-3.5 h-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveModal({ type: "settings" })}
                title={t.settingsTooltip}
                aria-label={t.settingsTooltip}
                className="flex items-center justify-center h-7 w-7 rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Right-Edge Drag Handle for Resizing Sidebar Width */}
          <div
            onMouseDown={(e) => {
              e.preventDefault();
              setIsResizingSidebar(true);
            }}
            title={t.resizeSidebarTooltip}
            className="absolute top-0 right-0 bottom-0 w-1 cursor-col-resize hover:bg-blue-500/60 active:bg-blue-500 transition-colors z-20"
          />
        </aside>
        )}

        {/* Center Embedded Multi-Tab & Split-Pane RDP Workspace */}
        <main className="flex-1 flex flex-col min-w-0 bg-slate-950">
          {/* Precision IDE Tab Bar — hidden in undocked or fullscreen mode */}
          {sessions.length > 0 && !isImmersiveMode && (
            <div className="h-9 flex items-center justify-between border-b border-slate-800/80 bg-slate-925 px-1.5 gap-2 shrink-0">
              {isSidebarCollapsed && (
                <div className="flex items-center gap-1 pr-1.5 border-r border-slate-800/80 shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsSidebarCollapsed(false)}
                    title={t.expandSidebar}
                    aria-label={t.expandSidebar}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-blue-400 hover:bg-slate-800 transition-colors"
                  >
                    <PanelLeftOpen className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCommandPaletteOpen(true)}
                    title={`${t.quickLauncherLabel} (Ctrl+K)`}
                    aria-label={t.quickLauncherLabel}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
                  >
                    <Search className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModal({ type: "quickConnect" })}
                    title={t.quickConnectTooltip}
                    aria-label={t.quickConnectBtn}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-amber-400 hover:bg-slate-800 transition-colors"
                  >
                    <Zap className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div
                role="tablist"
                aria-label={t.sessionTabsLabel}
                className="flex-1 flex items-center gap-1 overflow-x-auto min-w-0"
              >
                {sessions.map((s) => {
                  const isPrimary = s.sessionId === activeSessionId;
                  const isSplit = Boolean(hasSplit && s.sessionId === splitSessionId);
                  const isPairedLeft = Boolean(splitPair && s.sessionId === splitPair[0]);
                  const isPairedRight = Boolean(splitPair && s.sessionId === splitPair[1]);
                  const isInSplitPair = isPairedLeft || isPairedRight;
                  const isFocusedTab =
                    !hasSplit
                      ? isPrimary
                      : (isPrimary && focusedSplitPane === "left") ||
                        (isSplit && focusedSplitPane === "right");
                  const isTabDragged = dragTabId === s.sessionId;
                  const tabDropPos =
                    tabDropTarget?.sessionId === s.sessionId &&
                    dragTabId !== s.sessionId
                      ? tabDropTarget.position
                      : null;

                  return (
                    <div
                      key={s.sessionId}
                      draggable
                      onDragStart={(e) => {
                        e.stopPropagation();
                        setDragTabId(s.sessionId);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => {
                        setDragTabId(null);
                        setTabDropTarget(null);
                        setIsOverSplitDropzone(false);
                      }}
                      onDragOver={(e) => {
                        if (!dragTabId || dragTabId === s.sessionId) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = "move";
                        const rect = e.currentTarget.getBoundingClientRect();
                        const position: "before" | "after" =
                          e.clientX < rect.left + rect.width / 2
                            ? "before"
                            : "after";
                        if (
                          tabDropTarget?.sessionId !== s.sessionId ||
                          tabDropTarget.position !== position
                        ) {
                          setTabDropTarget({
                            sessionId: s.sessionId,
                            position,
                          });
                        }
                      }}
                      onDragLeave={(e) => {
                        if (
                          e.currentTarget.contains(
                            e.relatedTarget as Node | null
                          )
                        ) {
                          return;
                        }
                        setTabDropTarget((prev) =>
                          prev?.sessionId === s.sessionId ? null : prev
                        );
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (dragTabId && dragTabId !== s.sessionId) {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const position: "before" | "after" =
                            e.clientX < rect.left + rect.width / 2
                              ? "before"
                              : "after";
                          reorderSession(dragTabId, s.sessionId, position);
                        }
                        setDragTabId(null);
                        setTabDropTarget(null);
                      }}
                      onClick={() => activateSession(s.sessionId)}
                      role="tab"
                      tabIndex={0}
                      aria-selected={isPrimary || isSplit}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          activateSession(s.sessionId);
                        }
                      }}
                      className={`group relative flex items-center gap-1.5 h-7 rounded-md px-2.5 text-xs cursor-grab active:cursor-grabbing transition-colors shrink-0 ${
                        isTabDragged ? "opacity-40" : ""
                      } ${
                        isInSplitPair
                          ? hasSplit
                            ? `bg-indigo-600/20 text-indigo-100 font-medium border ${
                                isFocusedTab
                                  ? "border-indigo-400/80 ring-1 ring-indigo-400/30"
                                  : "border-indigo-500/45"
                              }`
                            : "bg-indigo-950/35 text-indigo-200/85 font-medium border border-indigo-500/30 hover:bg-indigo-900/40"
                          : isPrimary
                          ? "bg-slate-850 text-slate-100 font-medium border border-blue-500/60 ring-1 ring-blue-500/20"
                          : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200 border border-transparent"
                      }`}
                    >
                      {tabDropPos && (
                        <div
                          className={`pointer-events-none absolute top-0.5 bottom-0.5 w-0.5 rounded-full bg-blue-400 z-20 ${
                            tabDropPos === "before" ? "-left-0.5" : "-right-0.5"
                          }`}
                        />
                      )}
                      {isPairedLeft && (
                        <span className="rounded bg-indigo-500/25 border border-indigo-400/40 px-1 text-[10px] leading-4 font-semibold text-indigo-200">
                          {t.splitLeftBadge}
                        </span>
                      )}
                      {isPairedRight && (
                        <span className="rounded bg-indigo-500/25 border border-indigo-400/40 px-1 text-[10px] leading-4 font-semibold text-indigo-200">
                          {t.splitRightBadge}
                        </span>
                      )}
                      <StatusDot status={s.status} />
                      <ProtocolBadge protocol={s.protocol} />
                      <span className="truncate max-w-[140px]">{s.hostName}</span>

                      {s.isBackgroundPaused && (
                        <span
                          title={t.pausedTooltip}
                          className="rounded bg-slate-800 px-1 text-[10px] leading-4 text-slate-400"
                        >
                          {t.pausedBadge}
                        </span>
                      )}

                      <div className="flex items-center gap-0.5 ml-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void undockSession(s.sessionId);
                          }}
                          title={t.undockTooltip}
                          aria-label={t.undockTooltip}
                          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 rounded hover:bg-slate-700/80 p-0.5 text-slate-400 hover:text-slate-200 transition-opacity"
                        >
                          <ExternalLink className="w-3 h-3" />
                        </button>
                        {sessions.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSplitSession(s.sessionId);
                            }}
                            title={t.toggleSplitTooltip}
                            aria-label={t.toggleSplitTooltip}
                            className={`rounded p-0.5 transition-opacity ${
                              isSplit
                                ? "text-indigo-300 hover:bg-indigo-500/20 opacity-100"
                                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 text-slate-400 hover:bg-slate-700/80 hover:text-slate-200"
                            }`}
                          >
                            <Columns className="w-3 h-3" />
                          </button>
                        )}
                        {s.status === "connected" && s.protocol !== "sftp" ? (
                          <ConfirmButton
                            onConfirm={() => closeSession(s.sessionId)}
                            confirmLabel={t.confirmCloseSessionBtn}
                            title={t.closeTabTooltip}
                            ariaLabel={t.closeTabTooltip}
                            className="rounded hover:bg-red-500/20 p-0.5 text-slate-400 hover:text-red-300 transition-colors"
                            armedClassName="rounded bg-red-600 hover:bg-red-500 px-1.5 text-[10px] leading-4 font-semibold text-white"
                          >
                            <X className="w-3 h-3" />
                          </ConfirmButton>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              closeSession(s.sessionId);
                            }}
                            title={t.closeTabTooltip}
                            aria-label={t.closeTabTooltip}
                            className="rounded hover:bg-red-500/20 p-0.5 text-slate-400 hover:text-red-300 transition-colors"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Right-Side Explicit Split View Control Bar */}
              {sessions.length >= 2 && (
                <div className="flex items-center gap-1 pl-2 border-l border-slate-800/80 shrink-0">
                  {!hasSplit ? (
                    <button
                      type="button"
                      onClick={() => {
                        const other = sessions.find(
                          (s) => s.sessionId !== activeSessionId
                        );
                        if (other) toggleSplitSession(other.sessionId);
                      }}
                      title={t.toggleSplitTooltip}
                      className="flex items-center gap-1.5 h-7 rounded-md border border-slate-800 bg-slate-900/80 hover:bg-slate-800 px-2.5 text-xs font-medium text-slate-200 transition-colors"
                    >
                      <Columns className="w-3.5 h-3.5 text-indigo-400" />
                      <span>{t.splitViewBtn}</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-950/25 p-0.5">
                      {sessions.length > 2 && (
                        <select
                          value={splitSessionId || ""}
                          onChange={(e) => toggleSplitSession(e.target.value)}
                          title={t.rightPaneTargetTooltip}
                          aria-label={t.rightPaneTargetTooltip}
                          className="rounded bg-transparent hover:bg-slate-800/80 px-1.5 py-0.5 text-[11px] font-medium text-indigo-200 cursor-pointer focus:outline-none max-w-[140px]"
                        >
                          {sessions
                            .filter((s) => s.sessionId !== activeSessionId)
                            .map((s) => (
                              <option
                                key={s.sessionId}
                                value={s.sessionId}
                                className="bg-slate-900 text-slate-200"
                              >
                                [{t.splitRightBadge}] {s.hostName}
                              </option>
                            ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={swapSplitSessions}
                        title={t.swapSplitTooltip}
                        className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800 transition-colors"
                      >
                        <ArrowLeftRight className="w-3 h-3 text-indigo-300" />
                        <span className="hidden md:inline">{t.swapSplitBtn}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSplitSession(null)}
                        title={t.exitSplitTooltip}
                        className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-red-500/20 hover:text-red-200 transition-colors"
                      >
                        <X className="w-3 h-3" />
                        <span className="hidden md:inline">{t.exitSplitBtn}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Embedded RDP Canvas Panes */}
          {sessions.length === 0 ? (
            <div className="relative flex-1 flex flex-col items-center justify-center p-8">
              {isSidebarCollapsed && !isImmersiveMode && (
                <div className="absolute top-2.5 left-2.5 flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-925 p-1 shadow-lg">
                  <button
                    type="button"
                    onClick={() => setIsSidebarCollapsed(false)}
                    title={t.expandSidebar}
                    aria-label={t.expandSidebar}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-blue-400 hover:bg-slate-800 transition-colors"
                  >
                    <PanelLeftOpen className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCommandPaletteOpen(true)}
                    title={`${t.quickLauncherLabel} (Ctrl+K)`}
                    className="flex items-center gap-1.5 h-7 rounded-md px-2 text-xs text-slate-300 hover:bg-slate-800 transition-colors"
                  >
                    <Search className="w-3.5 h-3.5 text-slate-400" />
                    <kbd className="text-[10px] font-mono text-slate-400">Ctrl K</kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModal({ type: "quickConnect" })}
                    title={t.quickConnectTooltip}
                    className="flex items-center gap-1 h-7 rounded-md px-2 text-xs font-medium text-amber-300 hover:bg-slate-800 transition-colors"
                  >
                    <Zap className="w-3.5 h-3.5 text-amber-400" />
                    <span>{t.quickConnectBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModal({ type: "settings" })}
                    title={t.settingsTooltip}
                    aria-label={t.settingsTooltip}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              <div className="w-full max-w-md">
                <div className="mb-5 flex flex-col items-center text-center select-none">
                  <ContrixLogo className="w-14 h-14 drop-shadow-lg mb-2.5" />
                  <h1 className="text-base font-bold tracking-tight text-slate-100">
                    Contrix
                  </h1>
                  <p className="text-[11px] font-mono text-slate-500">
                    RDP · SSH · SFTP Control Matrix
                  </p>
                </div>
                {!config || config.hosts.length === 0 ? (
                  /* First run: nothing to open yet */
                  <div className="rounded-xl border border-dashed border-slate-800 px-5 py-6 text-center">
                    <p className="text-xs font-medium text-slate-200">{t.noHostsTitle}</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{t.noHostsDesc}</p>
                    <button
                      type="button"
                      onClick={() =>
                        setActiveModal(
                          config && config.folders.length === 0
                            ? { type: "folder", defaultParentId: null }
                            : { type: "host", defaultFolderId: selectedFolderId || undefined }
                        )
                      }
                      className="mt-4 inline-flex items-center gap-1.5 h-8 rounded-md bg-blue-600 hover:bg-blue-500 px-3.5 text-xs font-semibold text-white transition-colors"
                    >
                      {config && config.folders.length === 0 ? (
                        <>
                          <FolderPlus className="w-3.5 h-3.5" />
                          {t.addFolder}
                        </>
                      ) : (
                        <>
                          <Plus className="w-3.5 h-3.5" />
                          {t.addHost}
                        </>
                      )}
                    </button>
                  </div>
                ) : (
                  /* Recent hosts: the fastest path back into daily work */
                  <>
                    <h2 className="mb-2 px-1 text-[13px] font-medium text-slate-300">{t.recentHostsTitle}</h2>
                    {recentHosts.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-slate-800 px-5 py-6 text-center text-[11px] leading-relaxed text-slate-500">
                        {t.noRecentHosts}
                      </p>
                    ) : (
                      <div className="rounded-xl border border-slate-800/80 bg-slate-925 divide-y divide-slate-800/60 overflow-hidden">
                        {recentHosts.map((h) => {
                          const folder = config.folders.find((f) => f.id === h.folderId);
                          return (
                            <button
                              key={h.id}
                              type="button"
                              onClick={(e) => openHost(h, { forceNew: e.ctrlKey })}
                              title={`${t.connectBtn} ${h.name}`}
                              className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors group hover:bg-slate-800/50 focus-visible:bg-slate-800/50"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <Play
                                  className="w-3 h-3 shrink-0 text-slate-500 group-hover:text-blue-400 transition-colors"
                                  fill="currentColor"
                                />
                                <span className="text-xs font-medium text-slate-200 truncate">{h.name}</span>
                                <ProtocolBadge protocol={h.protocol} />
                                <span className="text-[11px] font-mono text-slate-400 tabular-nums truncate">
                                  {h.host}:{h.port}
                                </span>
                              </div>
                              {folder && (
                                <span className="flex items-center gap-1 text-[11px] text-slate-400 shrink-0">
                                  <Folder
                                    className="w-3 h-3"
                                    style={{ color: folder.color }}
                                    fill="currentColor"
                                    aria-hidden="true"
                                  />
                                  {folder.name}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}

                <div className="mt-4 flex items-center justify-between text-[11px] text-slate-500 px-1">
                  <span>
                    {t.quickLauncherLabel}{" "}
                    <kbd className="rounded bg-slate-900 border border-slate-800 px-1.5 py-0.5 font-mono text-slate-400 ml-1">
                      Ctrl+K
                    </kbd>
                  </span>
                  <span>
                    {t.toggleSidebarLabel}{" "}
                    <kbd className="rounded bg-slate-900 border border-slate-800 px-1.5 py-0.5 font-mono text-slate-400 ml-1">
                      Ctrl+\
                    </kbd>
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div
              ref={splitContainerRef}
              className="relative flex-1 flex min-h-0 overflow-hidden"
            >
              {/* Single-Instance Session Rendering: preserves xterm/canvas state across split & single views */}
              {sessions.map((s) => {
                const isLeftPane = s.sessionId === activeSessionId;
                const isRightPane = Boolean(hasSplit && s.sessionId === splitSessionId);
                const isVisible = isLeftPane || isRightPane;
                const isFocusedPane =
                  hasSplit &&
                  ((isLeftPane && focusedSplitPane === "left") ||
                    (isRightPane && focusedSplitPane === "right"));

                return (
                  <div
                    key={s.sessionId}
                    onMouseDownCapture={() => {
                      if (hasSplit) {
                        setFocusedSplitPane(isRightPane ? "right" : "left");
                      }
                    }}
                    style={
                      !isVisible
                        ? undefined
                        : hasSplit
                        ? {
                            width: `${isLeftPane ? splitRatio : 100 - splitRatio}%`,
                            order: isLeftPane ? 1 : 3,
                          }
                        : undefined
                    }
                    className={
                      !isVisible
                        ? "hidden"
                        : hasSplit
                        ? `h-full min-w-0 flex flex-col relative ${
                            isFocusedPane
                              ? "ring-1 ring-inset ring-blue-500/40"
                              : ""
                          }`
                        : "flex-1 min-w-0 h-full flex flex-col"
                    }
                  >
                    {s.protocol === "ssh" ? (
                      <SshTerminalPane
                        session={s}
                        isVisible={isVisible}
                        isSplitMode={hasSplit}
                      />
                    ) : s.protocol === "sftp" ? (
                      <SftpBrowserPane
                        session={s}
                        isVisible={isVisible}
                        isSplitMode={hasSplit}
                      />
                    ) : (
                      <RdpCanvasPane
                        session={s}
                        isVisible={isVisible}
                        isSplitMode={hasSplit}
                      />
                    )}
                  </div>
                );
              })}

              {/* Resizable Center Divider between Left (order 1) and Right (order 3) Split Panes */}
              {hasSplit && (
                <div
                  style={{ order: 2 }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setIsResizingSplit(true);
                  }}
                  onDoubleClick={() => setSplitRatio(50)}
                  title={t.resizeSplitTooltip}
                  className={`w-1.5 shrink-0 cursor-col-resize flex items-center justify-center border-x border-slate-800/90 transition-colors z-10 ${
                    isResizingSplit
                      ? "bg-blue-500/50"
                      : "bg-slate-900 hover:bg-blue-500/35"
                  }`}
                >
                  <div className="h-8 w-0.5 rounded-full bg-slate-600" />
                </div>
              )}

              {/* Right-Half Drag-and-Drop Overlay: Drag any host from the sidebar or a tab from the tab bar to the right side to open in Split */}
              {(dragItem?.kind === "host" ||
                (dragTabId && dragTabId !== activeSessionId)) && (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = "move";
                    if (!isOverSplitDropzone) setIsOverSplitDropzone(true);
                  }}
                  onDragLeave={() => setIsOverSplitDropzone(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsOverSplitDropzone(false);
                    if (dragTabId && dragTabId !== activeSessionId) {
                      toggleSplitSession(dragTabId);
                      setDragTabId(null);
                      setTabDropTarget(null);
                      return;
                    }
                    if (dragItem?.kind === "host") {
                      const draggedHost = config?.hosts.find(
                        (h) => h.id === dragItem.id
                      );
                      setDragItem(null);
                      setDropTarget(null);
                      if (draggedHost) {
                        openHost(draggedHost, { split: true });
                      }
                    }
                  }}
                  className={`absolute top-2 right-2 bottom-2 w-[48%] rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-2 transition-all z-30 ${
                    isOverSplitDropzone
                      ? "border-indigo-400 bg-indigo-950/75 text-indigo-100 shadow-2xl backdrop-blur-sm"
                      : "border-slate-700/80 bg-slate-900/55 text-slate-300 backdrop-blur-[2px]"
                  }`}
                >
                  <Columns className="w-6 h-6 text-indigo-400" />
                  <span className="text-xs font-semibold">
                    {t.dropToSplitPrompt}
                  </span>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

export default App;
