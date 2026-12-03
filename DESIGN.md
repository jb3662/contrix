# Contrix — Design System & Surface Specification (`Operate` Mode)

## 1. Visual World & Surface Mode
- **Surface Mode**: `Operate` (High-density infrastructure workstation: embedded RDP desktop, SSH terminal and SFTP browser in tabs and split panes). Dark theme by default, with a composed light theme (`data-theme="light"` remaps the slate scale; the native title bar follows via Tauri `setTheme`).
- **Design Thesis**: Precision, earned familiarity, zero decorative noise. The chrome recedes into a three-tier dark neutral hierarchy so the embedded 32-bit `<canvas>` desktop leads the viewport.
- **Anti-References Refused**:
  - No boxed cards inside boxed sidebar containers (replaced with clean IDE tree rows and folder section headers).
  - No zero-offset colored neon glows (`shadow-emerald-400/50`); status dots use crisp 2px surface rings.
  - No rainbow icon colors in global navigation; icons stay unified in muted slate and highlight on active/hover states.
  - No redundant status bars stealing vertical pixels from the remote desktop canvas.

## 2. Color & Surface Hierarchy
| Token Role | Value | Usage |
| :--- | :--- | :--- |
| **Canvas Void (`surface-0`)** | `#060911` (`slate-950`) | Remote desktop viewport background & deep inset inputs |
| **App Chrome (`surface-1`)** | `#0b101b` (`slate-925`) | Left host navigator, top header bar, inactive tab strip |
| **Elevated Control (`surface-2`)** | `#131b2e` (`slate-850`) | Active rows, toolbar pill clusters, modal dialogs, dropdowns |
| **Hairline Border (`border-subtle`)** | `rgba(148, 163, 184, 0.12)` | Structural pane dividers and control group outlines |
| **Primary Accent (`accent-primary`)** | `#2563eb` (`blue-600`) | Primary CTA, active tab indicator, keyboard focus ring |
| **Semantic Status** | Emerald `#10b981` / Amber `#f59e0b` / Red `#ef4444` / Slate | Live session / connecting or reconnecting / failed / cleanly ended (grey, matches the neutral "Session ended" card) |

### Color roles (binding)
- **Hue is reserved for connection status.** Only `StatusDot` (`src/components/ui.tsx`) decides status color; round dots are used for nothing else.
- **Protocol badges are neutral outlined monograms** (`ProtocolBadge`: slate border + slate text). Never tint RDP / SSH / SFTP — a green "SSH" next to a green "connected" dot is unreadable at a glance.
- **Folder color lives on a solid folder glyph**, never a dot, chosen from the curated swatch set (custom color still allowed).
- **Blue (`blue-600`) is the single action / selection color**, including active segmented controls.
- **Red is for failure and destructive confirmation only** (armed delete, failed connection). Cancelling a connection is a neutral secondary action.
- Secondary metadata text (IP:port, counts) uses `slate-400` or brighter; `slate-500/600` text is not used for information users scan.

## 3. Typography & Optical Alignment
- **UI Sans (`font-sans`)**: `'Segoe UI Variable Text', 'Inter', system-ui, sans-serif` — tuned for dark-mode legibility with slightly open tracking (`-0.01em` headings, `0.005em` labels).
- **Technical Mono (`font-mono`)**: `'Cascadia Mono', 'JetBrains Mono', 'Consolas', monospace` with `font-variant-numeric: tabular-nums` — strictly reserved for IP:Port addresses, pixel dimensions (`1920×1080`), file paths, and PowerShell commands.
- **Role Scale**:
  - Dialog Title: `15px` (`font-semibold`, `text-wrap: balance`)
  - Section / Host Title: `13px` (`font-medium`)
  - Control Label / Tree Item: `12px` (`font-medium`)
  - Technical Metadata (IP/Port, Keyboard Shortcuts): `11px` (`font-mono`, `tabular-nums`)
