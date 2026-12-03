pub mod config;
pub mod rdp;
pub mod rdp_clipboard;
pub mod rdp_std_security;
pub mod sftp;
pub mod ssh;
pub mod vault;

use config::{
    CredentialEntry, FolderEntry, GlobalSettings, HostEntry, PortableConfigManager, RdpConfigFile,
    SnippetEntry,
};
use rdp::{RdpConnectParams, RdpInputCommand, RdpSessionManager, RdpStreamEvent};
use serde::Serialize;
use sftp::{SftpAuthParams, SftpListResponse};
use ssh::{SshConnectParams, SshInputCommand, SshSessionManager, SshStreamEvent};
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{ipc::Channel, Manager, State, WebviewUrl, WebviewWindowBuilder};
use uuid::Uuid;
use vault::VaultMemoryState;
use zeroize::{Zeroize, ZeroizeOnDrop};

pub struct AppState {
    pub vault: VaultMemoryState,
    pub config: PortableConfigManager,
    pub rdp_sessions: RdpSessionManager,
    pub ssh_sessions: SshSessionManager,
    /// Credentials typed at connect time for hosts using `credentialId: "prompt"`.
    /// Memory only (never written to `rdp-config.json`), keyed by host ID, zeroized on removal.
    pub prompted_credentials: Mutex<HashMap<String, PromptedCredential>>,
    /// Ephemeral hosts created via Quick Connect. Memory only (never written to `rdp-config.json`).
    pub adhoc_hosts: Mutex<HashMap<String, HostEntry>>,
}

/// A one-off login typed in the "connect-time credential" dialog.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct PromptedCredential {
    domain: String,
    username: String,
    password: String,
}

/// Looks up a host by ID from saved config first, falling back to in-memory Quick Connect ad-hoc hosts.
fn find_host_entry(state: &AppState, host_id: &str) -> Result<HostEntry, String> {
    let cfg = state.config.get_config();
    if let Some(h) = cfg.hosts.iter().find(|h| h.id == host_id) {
        return Ok(h.clone());
    }
    if let Ok(adhoc) = state.adhoc_hosts.lock() {
        if let Some(h) = adhoc.get(host_id) {
            return Ok(h.clone());
        }
    }
    Err(format!("找不到主機設定: {host_id}"))
}

/// Resolves `(domain, username, password)` for a host: the connect-time credential when the host
/// uses `"prompt"`, otherwise its stored / inherited vault credential, otherwise empty strings
/// (RDP then lands on the Windows logon screen).
fn resolve_login(state: &AppState, host: &HostEntry) -> Result<(String, String, String), String> {
    if config::is_prompt_credential(&host.credential_id) {
        let cache = state.prompted_credentials.lock().map_err(|e| e.to_string())?;
        let cred = cache
            .get(&host.id)
            .ok_or_else(|| "此主機設定為「連線時輸入」，請先輸入登入帳密".to_string())?;
        return Ok((cred.domain.clone(), cred.username.clone(), cred.password.clone()));
    }
    // Check direct credential ID on ad-hoc or saved host first
    let cfg = state.config.get_config();
    let trimmed_cid = host.credential_id.trim();
    if !trimmed_cid.is_empty() && !trimmed_cid.eq_ignore_ascii_case("inherit") {
        if let Some(cred) = cfg.credentials.iter().find(|c| c.id == trimmed_cid) {
            let decrypted_pwd = state
                .vault
                .decrypt_secret(&cred.encrypted_password)
                .map_err(|e| e.to_string())?;
            return Ok((cred.domain.clone(), cred.username.clone(), (*decrypted_pwd).clone()));
        }
    }
    match state.config.resolve_host_credential(&host.id) {
        Some(cred) => {
            let decrypted_pwd = state
                .vault
                .decrypt_secret(&cred.encrypted_password)
                .map_err(|e| e.to_string())?;
            Ok((cred.domain, cred.username, (*decrypted_pwd).clone()))
        }
        None => Ok((String::new(), String::new(), String::new())),
    }
}

/// Registers an ephemeral Quick Connect host in memory (never written to `rdp-config.json`).
#[tauri::command]
fn register_adhoc_host(host: HostEntry, state: State<'_, AppState>) -> Result<(), String> {
    let mut adhoc = state.adhoc_hosts.lock().map_err(|e| e.to_string())?;
    adhoc.insert(host.id.clone(), host);
    Ok(())
}

/// Removes an ephemeral Quick Connect host from memory when its last tab closes.
#[tauri::command]
fn remove_adhoc_host(host_id: String, state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut adhoc) = state.adhoc_hosts.lock() {
        adhoc.remove(&host_id);
    }
    if let Ok(mut creds) = state.prompted_credentials.lock() {
        creds.remove(&host_id);
    }
    Ok(())
}

/// Stores a connect-time credential for this app run (replacing any previous one for the host).
#[tauri::command]
fn set_prompted_credential(
    host_id: String,
    domain: String,
    username: String,
    password: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut cache = state.prompted_credentials.lock().map_err(|e| e.to_string())?;
    cache.insert(
        host_id,
        PromptedCredential {
            domain: domain.trim().to_string(),
            username: username.trim().to_string(),
            password,
        },
    );
    Ok(())
}

/// Forgets a connect-time credential (last tab closed, or the user re-enters it after a failure).
#[tauri::command]
fn clear_prompted_credential(host_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut cache = state.prompted_credentials.lock().map_err(|e| e.to_string())?;
    cache.remove(&host_id);
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppBootstrapInfo {
    pub config_path: String,
    pub config: RdpConfigFile,
}

#[tauri::command]
fn get_bootstrap_info(state: State<'_, AppState>) -> AppBootstrapInfo {
    AppBootstrapInfo {
        config_path: state.config.current_path().to_string_lossy().to_string(),
        config: state.config.get_config(),
    }
}

#[tauri::command]
fn switch_portable_config_path(
    new_path: String,
    state: State<'_, AppState>,
) -> Result<AppBootstrapInfo, String> {
    state
        .config
        .switch_config_path(PathBuf::from(new_path))
        .map_err(|e| e.to_string())?;
    Ok(get_bootstrap_info(state))
}

#[tauri::command]
fn update_global_settings(
    settings: GlobalSettings,
    state: State<'_, AppState>,
) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    cfg.settings = settings;
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn upsert_credential(
    id: Option<String>,
    name: String,
    domain: String,
    username: String,
    plaintext_password: Option<String>,
    state: State<'_, AppState>,
) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    let cred_id = id.unwrap_or_else(|| format!("cred-{}", Uuid::new_v4()));

    let encrypted_password = match plaintext_password {
        Some(ref pwd) if !pwd.is_empty() => state
            .vault
            .encrypt_secret(pwd)
            .map_err(|e| e.to_string())?,
        _ => cfg
            .credentials
            .iter()
            .find(|c| c.id == cred_id)
            .map(|c| c.encrypted_password.clone())
            .unwrap_or_default(),
    };

    let entry = CredentialEntry {
        id: cred_id.clone(),
        name,
        domain,
        username,
        encrypted_password,
    };

    if let Some(existing) = cfg.credentials.iter_mut().find(|c| c.id == cred_id) {
        *existing = entry;
    } else {
        cfg.credentials.push(entry);
    }

    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn delete_credential(credential_id: String, state: State<'_, AppState>) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    cfg.credentials.retain(|c| c.id != credential_id);
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn upsert_folder(folder: FolderEntry, state: State<'_, AppState>) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    if let Some(existing) = cfg.folders.iter_mut().find(|f| f.id == folder.id) {
        *existing = folder;
    } else {
        cfg.folders.push(folder);
    }
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn delete_folder(folder_id: String, state: State<'_, AppState>) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    cfg.folders.retain(|f| f.id != folder_id);
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn upsert_host(host: HostEntry, state: State<'_, AppState>) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    if let Some(existing) = cfg.hosts.iter_mut().find(|h| h.id == host.id) {
        *existing = host;
    } else {
        cfg.hosts.push(host);
    }
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

/// Moves a host into `folder_id`, before `before_host_id` (or last in that folder). Array order
/// in `rdp-config.json` is the sidebar display order.
#[tauri::command]
fn move_host(
    host_id: String,
    folder_id: String,
    before_host_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    cfg.move_host(&host_id, &folder_id, before_host_id.as_deref())
        .map_err(|e| e.to_string())?;
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

/// Moves a folder under `parent_id` (`None` = root), before `before_folder_id` (or last).
#[tauri::command]
fn move_folder(
    folder_id: String,
    parent_id: Option<String>,
    before_folder_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    cfg.move_folder(&folder_id, parent_id.as_deref(), before_folder_id.as_deref())
        .map_err(|e| e.to_string())?;
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn delete_host(host_id: String, state: State<'_, AppState>) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    cfg.hosts.retain(|h| h.id != host_id);
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn upsert_snippet(snippet: SnippetEntry, state: State<'_, AppState>) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    if let Some(existing) = cfg.snippets.iter_mut().find(|s| s.id == snippet.id) {
        *existing = snippet;
    } else {
        cfg.snippets.push(snippet);
    }
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn delete_snippet(snippet_id: String, state: State<'_, AppState>) -> Result<RdpConfigFile, String> {
    let mut cfg = state.config.get_config();
    cfg.snippets.retain(|s| s.id != snippet_id);
    state
        .config
        .save_config(cfg.clone())
        .map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
async fn start_embedded_rdp_session(
    session_id: String,
    host_id: String,
    width: u16,
    height: u16,
    channel: Channel<RdpStreamEvent>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let host = find_host_entry(&state, &host_id)?;

    let (domain, username, password) = resolve_login(&state, &host)?;

    let params = RdpConnectParams {
        session_id,
        host_id: host.id,
        host_name: host.name,
        host_address: host.host,
        port: host.port,
        domain,
        username,
        password,
        width,
        height,
        enable_nla: host.enable_nla,
        enable_clipboard: host.enable_clipboard,
    };

    state
        .rdp_sessions
        .start_session(params, channel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_rdp_session_visibility(
    session_id: String,
    visible: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .rdp_sessions
        .set_session_visibility(&session_id, visible)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn send_rdp_input(
    session_id: String,
    command: RdpInputCommand,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .rdp_sessions
        .send_input(&session_id, command)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn close_rdp_session(session_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state
        .rdp_sessions
        .close_session(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_embedded_ssh_session(
    session_id: String,
    host_id: String,
    cols: u32,
    rows: u32,
    channel: Channel<SshStreamEvent>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let host = find_host_entry(&state, &host_id)?;

    let (_domain, username, password) = resolve_login(&state, &host)?;

    let params = SshConnectParams {
        session_id,
        host_id: host.id,
        host_name: host.name,
        host_address: host.host,
        port: host.port,
        username,
        password,
        ssh_key_path: host.ssh_key_path,
        cols,
        rows,
    };

    state
        .ssh_sessions
        .start_session(params, channel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn send_ssh_input(
    session_id: String,
    command: SshInputCommand,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .ssh_sessions
        .send_input(&session_id, command)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn close_ssh_session(session_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state
        .ssh_sessions
        .close_session(&session_id)
        .await
        .map_err(|e| e.to_string())
}

fn resolve_sftp_auth_params(
    host_id: &str,
    state: &State<'_, AppState>,
) -> Result<SftpAuthParams, String> {
    let host = find_host_entry(state, host_id)?;

    let (_domain, username, password) = resolve_login(state, &host)?;

    Ok(SftpAuthParams {
        host_address: host.host,
        port: host.port,
        username,
        password,
        ssh_key_path: host.ssh_key_path,
    })
}

#[tauri::command]
async fn sftp_list_dir(
    host_id: String,
    remote_path: String,
    state: State<'_, AppState>,
) -> Result<SftpListResponse, String> {
    let auth = resolve_sftp_auth_params(&host_id, &state)?;
    sftp::list_remote_directory(&auth, &remote_path)
        .await
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn sftp_upload_file(
    host_id: String,
    local_path: String,
    remote_dir: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let auth = resolve_sftp_auth_params(&host_id, &state)?;
    sftp::upload_file_to_remote(&auth, &local_path, &remote_dir)
        .await
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn sftp_download_file(
    host_id: String,
    remote_file_path: String,
    local_dest_path: String,
    avoid_overwrite: Option<bool>,
    state: State<'_, AppState>,
) -> Result<SftpDownloadResult, String> {
    let auth = resolve_sftp_auth_params(&host_id, &state)?;
    let (bytes, saved_path) = sftp::download_file_from_remote(
        &auth,
        &remote_file_path,
        &local_dest_path,
        avoid_overwrite.unwrap_or(false),
    )
    .await
    .map_err(|e| format!("{e:#}"))?;
    Ok(SftpDownloadResult { bytes, saved_path })
}

#[tauri::command]
async fn sftp_download_dir(
    host_id: String,
    remote_dir_path: String,
    local_dest_dir: String,
    avoid_overwrite: Option<bool>,
    state: State<'_, AppState>,
) -> Result<SftpDownloadResult, String> {
    let auth = resolve_sftp_auth_params(&host_id, &state)?;
    let (bytes, saved_path) = sftp::download_directory_from_remote(
        &auth,
        &remote_dir_path,
        &local_dest_dir,
        avoid_overwrite.unwrap_or(false),
    )
    .await
    .map_err(|e| format!("{e:#}"))?;
    Ok(SftpDownloadResult { bytes, saved_path })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SftpDownloadResult {
    bytes: u64,
    saved_path: String,
}

#[tauri::command]
async fn sftp_create_dir(
    host_id: String,
    remote_dir_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let auth = resolve_sftp_auth_params(&host_id, &state)?;
    sftp::create_remote_directory(&auth, &remote_dir_path)
        .await
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn sftp_delete_entry(
    host_id: String,
    remote_path: String,
    is_dir: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let auth = resolve_sftp_auth_params(&host_id, &state)?;
    sftp::delete_remote_entry(&auth, &remote_path, is_dir)
        .await
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn sftp_rename_entry(
    host_id: String,
    old_path: String,
    new_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let auth = resolve_sftp_auth_params(&host_id, &state)?;
    sftp::rename_remote_entry(&auth, &old_path, &new_path)
        .await
        .map_err(|e| format!("{e:#}"))
}

/// Spawns a standalone native window for an undocked session (`?undockHostId=...`).
#[tauri::command]
async fn undock_session_window(
    host_id: String,
    host_name: String,
    protocol: String,
    app: tauri::AppHandle,
) -> Result<String, String> {
    let sanitized_id: String = host_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let label = format!(
        "undock-{}-{}",
        sanitized_id,
        Uuid::new_v4().simple().to_string().chars().take(6).collect::<String>()
    );
    let url = format!(
        "index.html?undockHostId={}&label={}",
        host_id, label
    );
    let proto_upper = protocol.to_uppercase();
    // Same format the frontend keeps in sync afterwards: "Prod-DB-01 (RDP) — Contrix".
    let title = format!("{} ({}) — Contrix", host_name, proto_upper);

    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(1280.0, 820.0)
        .min_inner_size(720.0, 480.0)
        .resizable(true)
        .disable_drag_drop_handler();

    let win = builder.build().map_err(|e| e.to_string())?;
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
        let _ = win.set_icon(icon);
    }
    let _ = win.set_focus();
    Ok(label)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
                    let _ = window.set_icon(icon);
                }
            }
            Ok(())
        })
        .manage(AppState {
            vault: VaultMemoryState::new(),
            config: PortableConfigManager::new(),
            rdp_sessions: RdpSessionManager::new(),
            ssh_sessions: SshSessionManager::new(),
            prompted_credentials: Mutex::new(HashMap::new()),
            adhoc_hosts: Mutex::new(HashMap::new()),
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_info,
            switch_portable_config_path,
            update_global_settings,
            upsert_credential,
            delete_credential,
            upsert_folder,
            delete_folder,
            upsert_host,
            move_host,
            move_folder,
            set_prompted_credential,
            clear_prompted_credential,
            register_adhoc_host,
            remove_adhoc_host,
            delete_host,
            upsert_snippet,
            delete_snippet,
            start_embedded_rdp_session,
            set_rdp_session_visibility,
            send_rdp_input,
            close_rdp_session,
            start_embedded_ssh_session,
            send_ssh_input,
            close_ssh_session,
            sftp_list_dir,
            sftp_upload_file,
            sftp_download_file,
            sftp_download_dir,
            sftp_create_dir,
            sftp_delete_entry,
            sftp_rename_entry,
            undock_session_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running RDP Manager tauri application");
}
