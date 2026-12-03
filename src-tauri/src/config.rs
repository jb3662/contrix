use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::RwLock,
};

fn default_language() -> String {
    "zh-TW".to_string()
}

fn default_theme() -> String {
    "dark".to_string()
}

fn default_ssh_font_family() -> String {
    "\"Cascadia Mono\", \"JetBrains Mono\", Consolas, monospace".to_string()
}

fn default_ssh_font_size() -> u32 {
    13
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSettings {
    pub idle_lock_minutes: u32,
    /// Local folder used by the SFTP one-click download (formerly `sharedDrivePath`).
    #[serde(alias = "sharedDrivePath")]
    pub sftp_download_path: String,
    /// Default for the clipboard toggle on newly created hosts.
    #[serde(default = "default_true")]
    pub enable_clipboard_by_default: bool,
    pub health_check_interval_seconds: u32,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_ssh_font_family")]
    pub ssh_font_family: String,
    #[serde(default = "default_ssh_font_size")]
    pub ssh_font_size: u32,
    #[serde(default)]
    pub ssh_background_color: Option<String>,
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            idle_lock_minutes: 15,
            enable_clipboard_by_default: true,
            sftp_download_path: "D:\\RDP_Share".to_string(),
            health_check_interval_seconds: 30,
            language: default_language(),
            theme: default_theme(),
            ssh_font_family: default_ssh_font_family(),
            ssh_font_size: default_ssh_font_size(),
            ssh_background_color: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VaultHeader {
    pub kdf: String,
    pub salt: String,
    pub verifier: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialEntry {
    pub id: String,
    pub name: String,
    pub domain: String,
    pub username: String,
    /// AES-256-GCM encrypted password in `nonce_b64:ciphertext_b64` format
    pub encrypted_password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub default_credential_id: Option<String>,
    pub color: String,
}

fn default_protocol() -> String {
    "rdp".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostEntry {
    pub id: String,
    pub folder_id: String,
    pub name: String,
    #[serde(default = "default_protocol")]
    pub protocol: String,
    pub host: String,
    pub port: u16,
    /// Either `"inherit"` (inherits from folder), `"prompt"` (ask at connect time), or a specific credential ID
    pub credential_id: String,
    /// Optional remembered username when `credential_id == "prompt"` (password is still typed manually at connect time)
    #[serde(default)]
    pub default_username: String,
    /// Optional remembered domain when `credential_id == "prompt"`
    #[serde(default)]
    pub default_domain: String,
    /// Optional local SSH private key path (e.g. `C:\Users\me\.ssh\id_ed25519`)
    #[serde(default)]
    pub ssh_key_path: String,
    /// Enable Network Level Authentication (CredSSP). When false, connects via standard TLS to the Windows graphical logon screen with Autologon.
    #[serde(default = "default_true")]
    pub enable_nla: bool,
    /// Bidirectional text clipboard over the CLIPRDR static virtual channel (RDP only).
    #[serde(default = "default_true")]
    pub enable_clipboard: bool,
    pub tags: Vec<String>,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetEntry {
    pub id: String,
    pub name: String,
    pub command: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RdpConfigFile {
    pub version: u32,
    pub settings: GlobalSettings,
    pub vault: VaultHeader,
    pub credentials: Vec<CredentialEntry>,
    pub folders: Vec<FolderEntry>,
    pub hosts: Vec<HostEntry>,
    #[serde(default)]
    pub snippets: Vec<SnippetEntry>,
}

impl Default for RdpConfigFile {
    fn default() -> Self {
        Self {
            version: 1,
            settings: GlobalSettings::default(),
            vault: VaultHeader {
                kdf: "argon2id".to_string(),
                salt: String::new(),
                verifier: String::new(),
            },
            credentials: vec![],
            folders: vec![
                FolderEntry {
                    id: "folder-prod".to_string(),
                    name: "正式環境 (Prod)".to_string(),
                    parent_id: None,
                    default_credential_id: None,
                    color: "#ef4444".to_string(),
                },
                FolderEntry {
                    id: "folder-staging".to_string(),
                    name: "預備環境 (Staging)".to_string(),
                    parent_id: None,
                    default_credential_id: None,
                    color: "#f59e0b".to_string(),
                },
                FolderEntry {
                    id: "folder-dev".to_string(),
                    name: "測試環境 (Dev)".to_string(),
                    parent_id: None,
                    default_credential_id: None,
                    color: "#10b981".to_string(),
                },
            ],
            hosts: vec![
                HostEntry {
                    id: "host-prod-db-01".to_string(),
                    folder_id: "folder-prod".to_string(),
                    name: "Prod-DB-01".to_string(),
                    protocol: "rdp".to_string(),
                    host: "10.10.1.50".to_string(),
                    port: 3389,
                    credential_id: "inherit".to_string(),
                    default_username: String::new(),
                    default_domain: String::new(),
                    ssh_key_path: String::new(),
                    enable_nla: true,
                    enable_clipboard: true,
                    tags: vec!["SQLServer".to_string(), "Core".to_string()],
                    notes: "主要交易資料庫伺服器".to_string(),
                },
                HostEntry {
                    id: "host-prod-web-01".to_string(),
                    folder_id: "folder-prod".to_string(),
                    name: "Prod-IIS-Web01".to_string(),
                    protocol: "rdp".to_string(),
                    host: "10.10.1.21".to_string(),
                    port: 3389,
                    credential_id: "inherit".to_string(),
                    default_username: String::new(),
                    default_domain: String::new(),
                    ssh_key_path: String::new(),
                    enable_nla: true,
                    enable_clipboard: true,
                    tags: vec!["IIS".to_string(), "Frontend".to_string()],
                    notes: "對外 Web API 節點 #1".to_string(),
                },
                HostEntry {
                    id: "host-dev-win".to_string(),
                    folder_id: "folder-dev".to_string(),
                    name: "Dev-BuildServer".to_string(),
                    protocol: "rdp".to_string(),
                    host: "127.0.0.1".to_string(),
                    port: 3389,
                    credential_id: "inherit".to_string(),
                    default_username: String::new(),
                    default_domain: String::new(),
                    ssh_key_path: String::new(),
                    enable_nla: true,
                    enable_clipboard: true,
                    tags: vec!["Runner".to_string(), "Local".to_string()],
                    notes: "測試與 CI 打包機".to_string(),
                },
            ],
            snippets: vec![
                SnippetEntry {
                    id: "snip-iis-reset".to_string(),
                    name: "重啟 IIS 服務".to_string(),
                    command: "iisreset /noforce\n".to_string(),
                    description: "於系統管理員 PowerShell 重啟 IIS".to_string(),
                },
                SnippetEntry {
                    id: "snip-netstat".to_string(),
                    name: "檢查開啟的監聽 Port".to_string(),
                    command: "Get-NetTCPConnection -State Listen | Sort-Object LocalPort | Format-Table LocalAddress,LocalPort,OwningProcess -AutoSize\n".to_string(),
                    description: "列出所有 Listening TCP Ports".to_string(),
                },
            ],
        }
    }
}

/// `credentialId` sentinel: ask for the login at connect time and never store it.
pub const PROMPT_CREDENTIAL_ID: &str = "prompt";

pub fn is_prompt_credential(credential_id: &str) -> bool {
    credential_id.trim().eq_ignore_ascii_case(PROMPT_CREDENTIAL_ID)
}

/// Moves the item `id` within `items` (whose array order is the sidebar display order).
/// `update` is applied to the item first (e.g. to change its parent); it is then inserted right
/// before `before_id`, or after the last remaining item for which `is_sibling` holds (end of the
/// array when there is none). Returns `false` when `id` does not exist.
fn move_in_order<T>(
    items: &mut Vec<T>,
    id: &str,
    before_id: Option<&str>,
    get_id: impl Fn(&T) -> &str,
    update: impl FnOnce(&mut T),
    is_sibling: impl Fn(&T, &T) -> bool,
) -> bool {
    let Some(pos) = items.iter().position(|it| get_id(it) == id) else {
        return false;
    };
    if before_id == Some(id) {
        // Dropped right before itself: nothing moves.
        return true;
    }
    let mut item = items.remove(pos);
    update(&mut item);

    let before_pos = before_id.and_then(|b| items.iter().position(|it| get_id(it) == b));
    let insert_at = before_pos.unwrap_or_else(|| {
        items
            .iter()
            .rposition(|it| is_sibling(it, &item))
            .map_or(items.len(), |last| last + 1)
    });
    items.insert(insert_at, item);
    true
}

impl RdpConfigFile {
    /// Moves a host into `folder_id`, placed before `before_host_id` (or last in that folder).
    pub fn move_host(&mut self, host_id: &str, folder_id: &str, before_host_id: Option<&str>) -> Result<()> {
        if !self.folders.iter().any(|f| f.id == folder_id) {
            anyhow::bail!("找不到目標資料夾: {folder_id}");
        }
        let moved = move_in_order(
            &mut self.hosts,
            host_id,
            before_host_id,
            |h| h.id.as_str(),
            |h| h.folder_id = folder_id.to_string(),
            |a, b| a.folder_id == b.folder_id,
        );
        anyhow::ensure!(moved, "找不到主機: {host_id}");
        Ok(())
    }

    /// Moves a folder under `parent_id` (`None` = root), placed before `before_folder_id`
    /// (or last among its new siblings). Rejects moving a folder into itself or a descendant.
    pub fn move_folder(
        &mut self,
        folder_id: &str,
        parent_id: Option<&str>,
        before_folder_id: Option<&str>,
    ) -> Result<()> {
        if let Some(parent) = parent_id {
            anyhow::ensure!(self.folders.iter().any(|f| f.id == parent), "找不到目標資料夾: {parent}");
            // Walk up from the new parent; reaching `folder_id` would create a cycle.
            let mut curr = Some(parent.to_string());
            let mut depth = 0;
            while let Some(id) = curr {
                anyhow::ensure!(id != folder_id, "無法將資料夾移到自己或其子資料夾內");
                curr = self.folders.iter().find(|f| f.id == id).and_then(|f| f.parent_id.clone());
                depth += 1;
                anyhow::ensure!(depth < 64, "資料夾階層異常（可能有循環）");
            }
        }
        let moved = move_in_order(
            &mut self.folders,
            folder_id,
            before_folder_id,
            |f| f.id.as_str(),
            |f| f.parent_id = parent_id.map(str::to_string),
            |a, b| a.parent_id == b.parent_id,
        );
        anyhow::ensure!(moved, "找不到資料夾: {folder_id}");
        Ok(())
    }
}

/// Portable Config Manager:
/// Defaults to `rdp-config.json` right next to the executable (or workspace root during dev),
/// and allows switching to a custom path (e.g. OneDrive / Git folder) at runtime.
pub struct PortableConfigManager {
    config_path: RwLock<PathBuf>,
    config_data: RwLock<RdpConfigFile>,
}

impl PortableConfigManager {
    pub fn new() -> Self {
        let default_path = Self::resolve_default_portable_path();
        let config_data = if default_path.exists() {
            Self::read_from_disk(&default_path).unwrap_or_default()
        } else {
            let initial = RdpConfigFile::default();
            let _ = Self::write_to_disk(&default_path, &initial);
            initial
        };

        Self {
            config_path: RwLock::new(default_path),
            config_data: RwLock::new(config_data),
        }
    }

    /// Resolves `rdp-config.json` in the current executable's directory (Portable Mode).
    pub fn resolve_default_portable_path() -> PathBuf {
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(exe_dir) = exe_path.parent() {
                // During `cargo tauri dev`, if running inside `target/debug`, prefer workspace root if writable
                let candidate = exe_dir.join("rdp-config.json");
                return candidate;
            }
        }
        PathBuf::from("rdp-config.json")
    }

    pub fn current_path(&self) -> PathBuf {
        self.config_path.read().unwrap().clone()
    }

    pub fn get_config(&self) -> RdpConfigFile {
        self.config_data.read().unwrap().clone()
    }

    pub fn is_vault_initialized(&self) -> bool {
        let cfg = self.config_data.read().unwrap();
        !cfg.vault.salt.is_empty() && !cfg.vault.verifier.is_empty()
    }

    pub fn save_config(&self, updated: RdpConfigFile) -> Result<()> {
        let path = self.current_path();
        Self::write_to_disk(&path, &updated)?;
        *self.config_data.write().unwrap() = updated;
        Ok(())
    }

    pub fn switch_config_path(&self, new_path: PathBuf) -> Result<RdpConfigFile> {
        let loaded = if new_path.exists() {
            Self::read_from_disk(&new_path)?
        } else {
            let current = self.get_config();
            Self::write_to_disk(&new_path, &current)?;
            current
        };

        *self.config_path.write().unwrap() = new_path;
        *self.config_data.write().unwrap() = loaded.clone();
        Ok(loaded)
    }

    /// Resolves effective credential for a host, supporting multi-level folder credential inheritance (`"inherit"`).
    /// Also safely falls back to folder inheritance if a previously bound direct `credential_id` was deleted.
    pub fn resolve_host_credential(&self, host_id: &str) -> Option<CredentialEntry> {
        let cfg = self.config_data.read().unwrap();
        let host = cfg.hosts.iter().find(|h| h.id == host_id)?;
        let raw_cred_id = host.credential_id.trim();

        // "Connect-time" hosts never use stored or inherited credentials.
        if is_prompt_credential(raw_cred_id) {
            return None;
        }

        // 1. If the host specifies an explicit credential ID (not "inherit"), try finding it first
        if !raw_cred_id.is_empty() && !raw_cred_id.eq_ignore_ascii_case("inherit") {
            if let Some(direct) = cfg.credentials.iter().find(|c| c.id == raw_cred_id) {
                return Some(direct.clone());
            }
        }

        // 2. Otherwise (or if the direct credential ID no longer exists), walk up the folder hierarchy
        let mut current_folder_id = Some(host.folder_id.trim().to_string());
        let mut depth = 0;

        while let Some(fid) = current_folder_id {
            if fid.is_empty() || depth > 25 {
                break;
            }
            depth += 1;

            if let Some(folder) = cfg.folders.iter().find(|f| f.id == fid) {
                if let Some(ref cid) = folder.default_credential_id {
                    let clean_cid = cid.trim();
                    if !clean_cid.is_empty() && !clean_cid.eq_ignore_ascii_case("inherit") {
                        if let Some(inherited_cred) =
                            cfg.credentials.iter().find(|c| c.id == clean_cid)
                        {
                            return Some(inherited_cred.clone());
                        }
                    }
                }
                current_folder_id = folder
                    .parent_id
                    .as_ref()
                    .map(|p| p.trim().to_string())
                    .filter(|p| !p.is_empty());
            } else {
                break;
            }
        }

        None
    }

    fn read_from_disk(path: &Path) -> Result<RdpConfigFile> {
        let raw = fs::read_to_string(path)
            .with_context(|| format!("無法讀取設定檔: {}", path.display()))?;
        let parsed: RdpConfigFile = serde_json::from_str(&raw)
            .with_context(|| format!("設定檔 JSON 格式解析失敗: {}", path.display()))?;
        Ok(parsed)
    }

    fn write_to_disk(path: &Path, data: &RdpConfigFile) -> Result<()> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                fs::create_dir_all(parent)?;
            }
        }
        let pretty = serde_json::to_string_pretty(data)?;
        fs::write(path, pretty)
            .with_context(|| format!("無法寫入設定檔: {}", path.display()))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(id: &str, parent: Option<&str>) -> FolderEntry {
        FolderEntry {
            id: id.into(),
            name: id.into(),
            parent_id: parent.map(Into::into),
            default_credential_id: None,
            color: String::new(),
        }
    }

    fn host(id: &str, folder_id: &str) -> HostEntry {
        serde_json::from_value(serde_json::json!({
            "id": id, "folderId": folder_id, "name": id, "host": "10.0.0.1", "port": 3389,
            "credentialId": "inherit",
            "tags": [], "notes": ""
        }))
        .unwrap()
    }

    fn sample() -> RdpConfigFile {
        RdpConfigFile {
            folders: vec![folder("A", None), folder("B", None), folder("A1", Some("A"))],
            hosts: vec![host("h1", "A"), host("h2", "A"), host("h3", "A"), host("x1", "B")],
            ..RdpConfigFile::default()
        }
    }

    fn host_order(cfg: &RdpConfigFile, folder_id: &str) -> Vec<String> {
        cfg.hosts.iter().filter(|h| h.folder_id == folder_id).map(|h| h.id.clone()).collect()
    }

    #[test]
    fn reorder_host_within_folder() {
        let mut cfg = sample();
        cfg.move_host("h3", "A", Some("h1")).unwrap();
        assert_eq!(host_order(&cfg, "A"), ["h3", "h1", "h2"]);
        cfg.move_host("h3", "A", None).unwrap();
        assert_eq!(host_order(&cfg, "A"), ["h1", "h2", "h3"]);
        // Dropping "before itself" is a no-op.
        cfg.move_host("h2", "A", Some("h2")).unwrap();
        assert_eq!(host_order(&cfg, "A"), ["h1", "h2", "h3"]);
    }

    #[test]
    fn move_host_to_other_folder_at_position() {
        let mut cfg = sample();
        cfg.move_host("h2", "B", Some("x1")).unwrap();
        assert_eq!(host_order(&cfg, "A"), ["h1", "h3"]);
        assert_eq!(host_order(&cfg, "B"), ["h2", "x1"]);
        cfg.move_host("h1", "B", None).unwrap();
        assert_eq!(host_order(&cfg, "B"), ["h2", "x1", "h1"]);
        assert!(cfg.move_host("h1", "missing", None).is_err());
    }

    #[test]
    fn legacy_shared_drive_fields_still_load() {
        let legacy = serde_json::json!({
            "idleLockMinutes": 15,
            "sharedDrivePath": "E:\\Downloads",
            "enableSharedDriveByDefault": true,
            "enableClipboardByDefault": true,
            "healthCheckIntervalSeconds": 30
        });
        let settings: GlobalSettings = serde_json::from_value(legacy).unwrap();
        assert_eq!(settings.sftp_download_path, "E:\\Downloads");

        let legacy_host = serde_json::json!({
            "id": "h", "folderId": "A", "name": "h", "host": "10.0.0.1", "port": 3389,
            "credentialId": "inherit", "enableSharedDrive": true, "enableClipboard": true,
            "tags": [], "notes": ""
        });
        assert!(serde_json::from_value::<HostEntry>(legacy_host).is_ok());

        // New saves use the new key only.
        let saved = serde_json::to_value(&settings).unwrap();
        assert!(saved.get("sftpDownloadPath").is_some());
        assert!(saved.get("sharedDrivePath").is_none());
    }

    #[test]
    fn prompt_host_never_inherits_folder_credential() {
        let mut cfg = sample();
        cfg.credentials.push(CredentialEntry {
            id: "cred-1".into(),
            name: "shared".into(),
            domain: String::new(),
            username: "admin".into(),
            encrypted_password: String::new(),
        });
        cfg.folders[0].default_credential_id = Some("cred-1".into());
        cfg.hosts[1].credential_id = " Prompt ".into();
        let manager = PortableConfigManager {
            config_path: RwLock::new(PathBuf::from("unused.json")),
            config_data: RwLock::new(cfg),
        };

        // h1 inherits from folder A; h2 ("prompt") must not.
        assert_eq!(manager.resolve_host_credential("h1").map(|c| c.id), Some("cred-1".to_string()));
        assert!(manager.resolve_host_credential("h2").is_none());
    }

    #[test]
    fn reorder_and_reparent_folders() {
        let mut cfg = sample();
        cfg.move_folder("B", None, Some("A")).unwrap();
        let roots: Vec<_> = cfg.folders.iter().filter(|f| f.parent_id.is_none()).map(|f| f.id.as_str()).collect();
        assert_eq!(roots, ["B", "A"]);

        cfg.move_folder("B", Some("A"), Some("A1")).unwrap();
        let children: Vec<_> =
            cfg.folders.iter().filter(|f| f.parent_id.as_deref() == Some("A")).map(|f| f.id.as_str()).collect();
        assert_eq!(children, ["B", "A1"]);

        assert!(cfg.move_folder("A", Some("A1"), None).is_err(), "cycle must be rejected");
        assert!(cfg.move_folder("A", Some("A"), None).is_err(), "self-parent must be rejected");
    }
}
