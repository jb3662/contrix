use anyhow::{anyhow, Context, Result};
use async_trait::async_trait;
use russh::client;
use russh_keys::{key::PrivateKeyWithHashAlg, load_secret_key, PublicKey};
use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};

struct SftpClientHandler;

#[async_trait]
impl client::Handler for SftpClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &PublicKey,
    ) -> std::result::Result<bool, Self::Error> {
        Ok(true)
    }
}

#[derive(Debug, Clone)]
pub struct SftpAuthParams {
    pub host_address: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub ssh_key_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_unix: Option<u64>,
    pub permissions: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpListResponse {
    pub canonical_path: String,
    pub entries: Vec<SftpFileEntry>,
}

/// Connects and authenticates an SSH SFTP subsystem session (`request_subsystem(true, "sftp")`)
/// without requesting an interactive shell, ensuring full compatibility with SFTP-only (`internal-sftp` / `ChrootDirectory`) servers.
pub async fn connect_sftp_session(params: &SftpAuthParams) -> Result<SftpSession> {
    let target_addr = format!("{}:{}", params.host_address, params.port);

    let config = Arc::new(client::Config {
        inactivity_timeout: Some(Duration::from_secs(300)),
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        preferred: crate::ssh::build_compat_ssh_preferred(),
        ..Default::default()
    });

    let mut handle = timeout(
        Duration::from_secs(10),
        client::connect(
            config,
            (params.host_address.as_str(), params.port),
            SftpClientHandler,
        ),
    )
    .await
    .context("SFTP TCP 連線逾時 (10s)")?
    .with_context(|| format!("無法連線至 SFTP 主機 {target_addr}"))?;

    let user = if params.username.trim().is_empty() {
        "root".to_string()
    } else {
        params.username.trim().to_string()
    };

    let mut authenticated = false;

    if !params.ssh_key_path.trim().is_empty() {
        let key_path = params.ssh_key_path.trim();
        let passphrase = if params.password.is_empty() {
            None
        } else {
            Some(params.password.as_str())
        };

        let key_pair = Arc::new(
            load_secret_key(key_path, passphrase)
                .with_context(|| format!("無法載入或解密 SSH 私鑰檔案: {key_path}"))?,
        );
        let hash_alg = if key_pair.algorithm().is_rsa() {
            Some(russh_keys::HashAlg::Sha256)
        } else {
            None
        };
        let key_with_alg =
            PrivateKeyWithHashAlg::new(key_pair, hash_alg).context("封裝 SSH 私鑰演算法失敗")?;

        authenticated = handle
            .authenticate_publickey(&user, key_with_alg)
            .await
            .context("SFTP 私鑰驗證過程發生錯誤")?;
    }

    if !authenticated && !params.password.is_empty() {
        authenticated = handle
            .authenticate_password(&user, &params.password)
            .await
            .context("SFTP 密碼驗證過程發生錯誤")?;
    }

    if !authenticated {
        return Err(anyhow!(
            "SFTP 認證失敗（使用者: {user}）。請確認已綁定正確的登入憑證密碼或有效的 SSH 私鑰路徑。"
        ));
    }

    let channel = handle
        .channel_open_session()
        .await
        .context("無法開啟 SSH SFTP Channel")?;

    channel
        .request_subsystem(true, "sftp")
        .await
        .context("伺服器拒絕啟動 SFTP 子系統 (subsystem sftp)")?;

    let sftp = SftpSession::new(channel.into_stream())
        .await
        .context("初始化 SFTP 協定交握失敗")?;

    Ok(sftp)
}

pub async fn list_remote_directory(
    params: &SftpAuthParams,
    remote_path: &str,
) -> Result<SftpListResponse> {
    let sftp = connect_sftp_session(params).await?;

    let requested = if remote_path.trim().is_empty() {
        "."
    } else {
        remote_path.trim()
    };

    let canonical_path = sftp
        .canonicalize(requested)
        .await
        .unwrap_or_else(|_| requested.to_string());

    let read_dir = sftp
        .read_dir(&canonical_path)
        .await
        .with_context(|| format!("無法讀取遠端目錄: {canonical_path}"))?;

    let mut entries = Vec::new();
    for entry in read_dir {
        let name = entry.file_name();
        if name == "." || name == ".." {
            continue;
        }
        let meta = entry.metadata();
        let is_dir = meta.is_dir();
        let size = meta.size.unwrap_or(0);
        let modified_unix = meta.mtime.map(|m| m as u64);
        let permissions = format!("{:?}", meta.file_type());

        let full_path = if canonical_path.ends_with('/') {
            format!("{canonical_path}{name}")
        } else {
            format!("{canonical_path}/{name}")
        };

        entries.push(SftpFileEntry {
            name,
            path: full_path,
            is_dir,
            size,
            modified_unix,
            permissions,
        });
    }

    // Sort directories first, then alphabetically case-insensitive
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let _ = sftp.close().await;

    Ok(SftpListResponse {
        canonical_path,
        entries,
    })
}

pub async fn upload_file_to_remote(
    params: &SftpAuthParams,
    local_path: &str,
    remote_dir: &str,
) -> Result<String> {
    let local = Path::new(local_path);
    let file_name = local
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| anyhow!("無效的本機檔案名稱: {local_path}"))?;

    let mut local_file = File::open(local)
        .await
        .with_context(|| format!("無法開啟本機檔案: {local_path}"))?;
    let mut buffer = Vec::new();
    local_file
        .read_to_end(&mut buffer)
        .await
        .with_context(|| format!("讀取本機檔案失敗: {local_path}"))?;

    let sftp = connect_sftp_session(params).await?;
    let remote_full_path = if remote_dir.ends_with('/') {
        format!("{remote_dir}{file_name}")
    } else {
        format!("{remote_dir}/{file_name}")
    };

    let mut remote_file = sftp
        .create(&remote_full_path)
        .await
        .with_context(|| format!("無法於遠端建立檔案: {remote_full_path}"))?;

    remote_file
        .write_all(&buffer)
        .await
        .with_context(|| format!("寫入遠端檔案失敗: {remote_full_path}"))?;
    let _ = remote_file.flush().await;
    let _ = sftp.close().await;

    Ok(remote_full_path)
}

/// Returns `path` itself if it is free, otherwise `name (1).ext`, `name (2).ext`, ... (first free one).
pub fn unique_destination(path: &Path) -> std::path::PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let parent = path.parent().unwrap_or_else(|| Path::new(""));
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (1..)
        .map(|n| parent.join(format!("{stem} ({n}){ext}")))
        .find(|candidate| !candidate.exists())
        .expect("an unused file name always exists")
}

/// Downloads a remote file. With `avoid_overwrite` (one-click download, no dialog) an existing local
/// file is never replaced: the copy gets a ` (n)` suffix. Returns `(bytes, final local path)`.
pub async fn download_file_from_remote(
    params: &SftpAuthParams,
    remote_file_path: &str,
    local_dest_path: &str,
    avoid_overwrite: bool,
) -> Result<(u64, String)> {
    let sftp = connect_sftp_session(params).await?;

    let mut remote_file = sftp
        .open(remote_file_path)
        .await
        .with_context(|| format!("無法開啟遠端檔案: {remote_file_path}"))?;

    let mut buffer = Vec::new();
    remote_file
        .read_to_end(&mut buffer)
        .await
        .with_context(|| format!("讀取遠端檔案內容失敗: {remote_file_path}"))?;

    let requested = Path::new(local_dest_path);
    if let Some(parent) = requested.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            tokio::fs::create_dir_all(parent)
                .await
                .with_context(|| format!("無法建立本機下載資料夾: {}", parent.display()))?;
        }
    }
    let dest = if avoid_overwrite {
        unique_destination(requested)
    } else {
        requested.to_path_buf()
    };
    let dest_display = dest.to_string_lossy().into_owned();

    let mut local_file = File::create(&dest)
        .await
        .with_context(|| format!("無法建立本機檔案: {dest_display}"))?;
    local_file
        .write_all(&buffer)
        .await
        .with_context(|| format!("寫入本機檔案失敗: {dest_display}"))?;
    let _ = local_file.flush().await;
    let _ = sftp.close().await;

    Ok((buffer.len() as u64, dest_display))
}

/// Recursively downloads an entire remote directory tree over a single SFTP session.
/// Returns `(total_bytes_downloaded, final_local_directory_path)`.
pub async fn download_directory_from_remote(
    params: &SftpAuthParams,
    remote_dir_path: &str,
    local_dest_dir: &str,
    avoid_overwrite: bool,
) -> Result<(u64, String)> {
    let sftp = connect_sftp_session(params).await?;

    let root_local = Path::new(local_dest_dir).to_path_buf();
    tokio::fs::create_dir_all(&root_local)
        .await
        .with_context(|| format!("無法建立本機下載資料夾: {}", root_local.display()))?;

    let root_display = root_local.to_string_lossy().into_owned();
    let mut total_bytes: u64 = 0;

    let mut queue = std::collections::VecDeque::new();
    queue.push_back((remote_dir_path.to_string(), root_local));

    while let Some((cur_remote, cur_local)) = queue.pop_front() {
        tokio::fs::create_dir_all(&cur_local)
            .await
            .with_context(|| format!("無法建立本機子資料夾: {}", cur_local.display()))?;

        let read_dir = sftp
            .read_dir(&cur_remote)
            .await
            .with_context(|| format!("無法讀取遠端資料夾: {cur_remote}"))?;

        for entry in read_dir {
            let name = entry.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let meta = entry.metadata();
            let child_remote = if cur_remote.ends_with('/') {
                format!("{cur_remote}{name}")
            } else {
                format!("{cur_remote}/{name}")
            };
            let child_local = cur_local.join(&name);

            if meta.is_dir() {
                queue.push_back((child_remote, child_local));
            } else {
                let mut remote_file = sftp
                    .open(&child_remote)
                    .await
                    .with_context(|| format!("無法開啟遠端檔案: {child_remote}"))?;
                let mut buffer = Vec::new();
                remote_file
                    .read_to_end(&mut buffer)
                    .await
                    .with_context(|| format!("讀取遠端檔案內容失敗: {child_remote}"))?;

                let final_file_path = if avoid_overwrite {
                    unique_destination(&child_local)
                } else {
                    child_local
                };

                let mut local_file = File::create(&final_file_path).await.with_context(|| {
                    format!("無法建立本機檔案: {}", final_file_path.display())
                })?;
                local_file
                    .write_all(&buffer)
                    .await
                    .with_context(|| format!("寫入本機檔案失敗: {}", final_file_path.display()))?;
                let _ = local_file.flush().await;
                total_bytes += buffer.len() as u64;
            }
        }
    }

    let _ = sftp.close().await;
    Ok((total_bytes, root_display))
}

pub async fn create_remote_directory(
    params: &SftpAuthParams,
    remote_dir_path: &str,
) -> Result<()> {
    let sftp = connect_sftp_session(params).await?;
    sftp.create_dir(remote_dir_path)
        .await
        .with_context(|| format!("無法建立遠端資料夾: {remote_dir_path}"))?;
    let _ = sftp.close().await;
    Ok(())
}

pub async fn delete_remote_entry(
    params: &SftpAuthParams,
    remote_path: &str,
    is_dir: bool,
) -> Result<()> {
    let sftp = connect_sftp_session(params).await?;
    if is_dir {
        sftp.remove_dir(remote_path)
            .await
            .with_context(|| format!("無法刪除遠端資料夾 (請確認資料夾已清空): {remote_path}"))?;
    } else {
        sftp.remove_file(remote_path)
            .await
            .with_context(|| format!("無法刪除遠端檔案: {remote_path}"))?;
    }
    let _ = sftp.close().await;
    Ok(())
}

pub async fn rename_remote_entry(
    params: &SftpAuthParams,
    old_path: &str,
    new_path: &str,
) -> Result<()> {
    let sftp = connect_sftp_session(params).await?;
    sftp.rename(old_path, new_path)
        .await
        .with_context(|| format!("無法重新命名遠端項目: {old_path} -> {new_path}"))?;
    let _ = sftp.close().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::unique_destination;

    #[test]
    fn unique_destination_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("contrix-sftp-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("report.tar.gz");
        assert_eq!(unique_destination(&target), target, "free path is used as-is");

        std::fs::write(&target, b"a").unwrap();
        let first = unique_destination(&target);
        assert_eq!(first, dir.join("report.tar (1).gz"));
        std::fs::write(&first, b"b").unwrap();
        assert_eq!(unique_destination(&target), dir.join("report.tar (2).gz"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
