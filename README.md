# Contrix — Embedded Multi-Protocol Remote Operations Workbench (RDP / SSH / SFTP)

**English** | [繁體中文](README.zh-TW.md)

A portable desktop workbench built for hands-on infrastructure operations: manage **RDP remote desktops, SSH terminals, and SFTP file transfers** inside a single window with tabs and side-by-side split views. Ships as a single `.exe` paired with a JSON config file — zero installation required, ready for a USB drive or synced folder.

Built with **Tauri v2 (Rust) + React 18 + TypeScript + Tailwind CSS**. RDP sessions are decoded by [`ironrdp`](https://github.com/Devolutions/IronRDP) and rendered onto an HTML5 `<canvas>`, SSH / SFTP are powered by [`russh`](https://github.com/Eugeny/russh) and `russh-sftp`, and terminals run on xterm.js.

---

## Features

### RDP Remote Desktop
- **Embedded Canvas**: Remote desktops open directly inside tabs with Scale-to-Fit / 1:1 pixel mapping, HiDPI support, and fixed resolutions (1080p / 1440p / 900p). Changing resolution mid-session requires clicking "Apply & reconnect", preventing accidental disconnects from dropdown browsing.
- **Automatic Security Fallback**: Attempts **NLA (CredSSP) → TLS → Standard RDP Security (RC4)** automatically with zero manual configuration (see [Legacy RC4 Hosts](#legacy-standard-rdp-security--rc4-hosts) below).
- **Bidirectional Clipboard (`CLIPRDR`, text & files)**
  - Text: Remote copies sync straight to the local clipboard; local text syncs back to the remote desktop when focus returns.
  - Files: Copy files or folders locally in File Explorer and paste directly inside the remote session (streamed on demand when the remote pastes). Files copied remotely download to `%TEMP%\contrix-clipboard` before being placed on the local clipboard; transfers up to 100 MB run automatically, while larger ones prompt in the bottom-right corner first.
  - Can be disabled per host.
- **Background Tab Throttling**: Switching to another tab keeps the RDP session alive while pausing canvas redraws; switching back immediately triggers a full frame refresh.
- **Opt-in Auto-Reconnect** (triggers only after unexpected disconnects), **Ctrl+Alt+Del**, and **Snippet Auto-Typing** (typed into the remote via the keyboard channel).

### SSH Terminal
- xterm.js terminal with a toolbar Appearance menu for font family, font size, and background color, plus `Ctrl` `+` / `-` / `0` inside the terminal for quick zoom.
- Multiple concurrent terminal tabs to the same host, with one-click snippet execution.
- Built-in **SFTP Side Drawer** to browse and transfer files without opening a separate session.
- Supports private key authentication (`id_ed25519`, PEM, etc.) and legacy server compatibility: automatically falls back to DH group14/group1, AES-CBC / 3DES ciphers, and 1024-bit RSA host keys.

### SFTP File Transfer
- Usable as a standalone SFTP host tab or as a slide-out drawer inside any SSH tab.
- Upload, download, create folder, rename, and delete (two-step confirmation for deletes).
- **Multi-select batch download** and **recursive folder download**: save to a chosen location or 1-click download into your "SFTP Download Folder" (configurable in Settings, defaults to `D:\RDP_Share`) with automatic ` (n)` collision avoidance so existing files are never overwritten.
- Single-operation failures display a dismissible error banner without clearing the current directory listing.

### Workspace
- **Tabs, Side-by-Side Split View & Standalone Windows**: Drag tabs to reorder; undock any tab into its own native window with live host titles (e.g., `Prod-DB-01 (RDP) — Contrix`).
- **Fullscreen Mode**: The toolbar auto-hides by default and slides out when pointing at the top edge, or can be pinned permanently in place.
- **Native Host Tree**
  - Nested folders with drag-and-drop moves and sibling reordering for both hosts and folders.
  - Context menu: Connect, Open in Split View, New Connection, Copy Address, Duplicate Host, Edit.
  - Full keyboard navigation: `↑`/`↓` to move, `←`/`→` to collapse/expand, `Enter` to connect, `F2` to edit.
  - Live status dots on active hosts (green = connected, amber = connecting, red = failed).
- **`Ctrl+K` Quick Launcher** to search saved hosts; **`Ctrl+Shift+K` Quick Connect** to dial `10.0.0.5` or `root@host:22` directly on the fly without saving a host entry.
- Connection failures show plain-language explanations and next steps, keeping raw error logs tucked inside "Details".
- English / Traditional Chinese (`zh-TW`) UI and Dark / Light themes (synced with the native Windows title bar).
- Native desktop safeguards: `F5` / `Ctrl+R` reload is blocked (protecting live sessions from accidental drops), alongside browser context menus and webview zoom.

### Configuration & Credentials
- **Single Portable `rdp-config.json`**: Stored beside the executable by default, or pointed to a OneDrive / Git folder in Settings. Folders, hosts, and IPs remain clean plaintext JSON for easy editing and diffing.
- **Credential Inheritance**: Assign a default credential on any folder so subfolders and hosts inherit it automatically, or override per host.
- **Ask at Connect Time (Not Saved)**: Hosts can prompt for a password on every connect, with an option to remember the username and domain; entered passwords remain strictly in memory for the current run.

> ⚠️ **About Password Encryption**: Saved passwords in `rdp-config.json` are encrypted with AES-256-GCM using a key embedded in the application (so the portable config opens on any machine without a master password). This keeps plaintext passwords out of the file, **but anyone with access to both `rdp-config.json` and Contrix can decrypt them**. Treat `rdp-config.json` as sensitive data, and use "Ask at connect time (not saved)" for sensitive hosts.

---

## Security Notes

Contrix is designed for trusted internal networks and VPN operations, prioritizing connection convenience:

- **RDP does not validate server TLS certificates** (self-signed certificates are accepted).
- **SSH automatically accepts server host keys** without checking `known_hosts`.
- The config encryption key is embedded in the binary (see note above).

Use only on trusted networks.

### Legacy Standard RDP Security / RC4 Hosts

When a remote host enforces the "RDP Security Layer" (responding with *server only supports Standard RDP Security*), Contrix automatically reconnects using Standard RDP Security (RC4) across 40-, 56-, and 128-bit encryption levels, supporting both proprietary server certificates and X.509 certificate chains. Active RC4 connections display **`[Standard RDP Security / RC4]`** in the status bar.

> ⚠️ Standard RDP Security provides no server identity verification, no NLA pre-authentication, and relies on weak RC4 ciphers — use only on trusted internal networks. Where possible, switch the host to TLS or NLA:
> In Group Policy, set `Computer Configuration → Administrative Templates → Windows Components → Remote Desktop Services → Remote Desktop Session Host → Security → "Require use of specific security layer for remote (RDP) connections"` to **SSL**.
>
> **FIPS** encryption level is not currently supported.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Quick Launcher (search hosts) |
| `Ctrl+Shift+K` | Quick Connect (ad-hoc address) |
| `Ctrl+\` | Collapse / expand sidebar |
| `F11` | Toggle fullscreen |
| `Ctrl+Alt+Home` | Release keyboard focus from RDP canvas or SSH terminal |
| `Enter` / `Shift+Enter` / `Ctrl+Enter` | Sidebar: Connect / Open in split / Force new session |
| `F2` | Sidebar: Edit selected host or folder |
| `Menu` or `Shift+F10` | Sidebar: Open context menu |

`Ctrl+K`, `Ctrl+\`, and `F11` are always reserved by Contrix and never forwarded remotely; all other keys go to the remote session whenever the RDP canvas or terminal has focus.

---

## Development & Building

### Frontend UI Preview Only (No Rust Required)

`src/services/tauriBridge.ts` falls back to mock data in a standard browser so you can preview the UI directly:

```powershell
npm install
npm run dev
```

### Building the Desktop App

Prerequisites (uses the Windows GNU ABI toolchain — Visual Studio is not required):

```powershell
# Node.js (managed via fnm)
winget install --id Schniz.fnm -e
fnm install --lts

# Rust with gnullvm as the default toolchain
winget install --id Rustlang.Rustup -e
rustup default stable-x86_64-pc-windows-gnullvm

# LLVM-MinGW linker
winget install --id MartinStorsjo.LLVM-MinGW.UCRT -e
```

`npm run tauri*` automatically prepends Cargo, fnm, and LLVM-MinGW to `PATH` via `run-tauri.ps1`:

```powershell
npm run tauri:dev        # Launch desktop window in dev mode
npm run tauri:portable   # Portable executable: src-tauri/target/release/contrix.exe
npm run tauri:build      # Full installer bundle
```

Unit tests:

```powershell
cd src-tauri
cargo test --lib
```

### Project Structure

| Path | Description |
| --- | --- |
| `src-tauri/src/rdp.rs` | RDP connection lifecycle, input, and frame streaming |
| `src-tauri/src/rdp_std_security.rs` | Standard RDP Security (RC4) compatibility layer |
| `src-tauri/src/rdp_clipboard.rs` | Bidirectional RDP clipboard (text & files) |
| `src-tauri/src/ssh.rs`, `sftp.rs` | SSH terminal & SFTP file operations |
| `src-tauri/src/config.rs`, `vault.rs` | Portable config, credential inheritance & AES-GCM crypto |
| `src-tauri/patches/ssh-key` | Patched `ssh-key` crate (permits 1024-bit RSA host keys) |
| `src/App.tsx` | Main workspace, host tree sidebar, tabs & split layout |
| `src/components/` | RDP / SSH / SFTP panes, modals, shared UI primitives (`ui.tsx`) |
| `src/i18n/translations.ts` | English & Traditional Chinese UI strings |

See [`DESIGN.md`](DESIGN.md) for visual design specifications and [`CLAUDE.md`](CLAUDE.md) for engineering conventions.

---

## License

Licensed under the [MIT License](LICENSE).
