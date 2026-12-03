import { useEffect } from "react";

/**
 * Turns off the WebView2 behaviours that give the app away as a web page, and that can destroy
 * live sessions (F5 / Ctrl+R reload the whole app and drop every RDP / SSH connection).
 *
 * Listeners run in the bubble phase on window, so the RDP canvas and xterm still receive every key
 * first (Ctrl+R stays reverse-search in bash, F5 still reaches the remote desktop); only the
 * browser's default action is cancelled afterwards.
 */

/** Ctrl/⌘ + key combos the browser would act on: reload, print, find, save, view source, zoom… */
const BLOCKED_MOD_KEYS = new Set(["r", "p", "f", "g", "s", "u", "o", "n", "h", "j", "=", "+", "-", "_", "0"]);

const isBrowserShortcut = (e: KeyboardEvent): boolean => {
  const key = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (key === "f5" || key === "f3" || key === "f7") return true; // reload, find next, caret browsing
  if (key === "browserrefresh" || key === "browserback" || key === "browserforward") return true;
  if (e.altKey && !mod && (key === "arrowleft" || key === "arrowright")) return true; // history
  return mod && !e.altKey && BLOCKED_MOD_KEYS.has(key);
};

/** Text fields keep the system Cut / Copy / Paste menu; everything else gets no browser menu. */
const wantsNativeTextMenu = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(".xterm")) return false; // the terminal pane handles right-click itself
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return !target.disabled;
  if (target instanceof HTMLInputElement) {
    return !target.disabled && ["text", "search", "password", "email", "url", "number", "tel"].includes(target.type);
  }
  return false;
};

export function useNativeAppBehavior() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isBrowserShortcut(e)) e.preventDefault();
    };
    const onContextMenu = (e: MouseEvent) => {
      if (!wantsNativeTextMenu(e.target)) e.preventDefault();
    };
    // Ctrl + wheel / touchpad pinch would zoom the whole UI.
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) e.preventDefault();
    };
    // A file dropped outside a real drop zone would make the webview navigate to it.
    const isFileDrag = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes("Files"));
    const onDragOver = (e: DragEvent) => {
      if (isFileDrag(e) && !e.defaultPrevented) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      }
    };
    const onDrop = (e: DragEvent) => {
      if (isFileDrag(e)) e.preventDefault();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);
}
