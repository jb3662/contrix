use anyhow::{anyhow, Context, Result};
use async_trait::async_trait;
use russh::{client, ChannelMsg, Disconnect};
use russh_keys::{key::PrivateKeyWithHashAlg, load_secret_key, PublicKey};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Arc,
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::{
    sync::{mpsc, RwLock},
    time::timeout,
};

struct SshClientHandler;

#[async_trait]
impl client::Handler for SshClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &PublicKey,
    ) -> std::result::Result<bool, Self::Error> {
        // Internal ops convenience: accept host keys automatically
        Ok(true)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SshStreamEvent {
    State {
        session_id: String,
        status: String,
        message: String,
    },
    Data {
        session_id: String,
        data: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SshInputCommand {
    Write { data: String },
    Resize { cols: u32, rows: u32 },
    Disconnect,
}

#[derive(Debug, Clone)]
pub struct SshConnectParams {
    pub session_id: String,
    pub host_id: String,
    pub host_name: String,
    pub host_address: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub ssh_key_path: String,
    pub cols: u32,
    pub rows: u32,
}

/// Broad SSH algorithm preference list: modern algorithms first, with automatic fallback to
/// ECDH NIST-P, DH group14/group1-sha1, and AES-CBC / 3DES-CBC for older Linux, Windows, and
/// enterprise SFTP/network appliances.
pub fn build_compat_ssh_preferred() -> russh::Preferred {
    russh::Preferred {
        kex: std::borrow::Cow::Borrowed(&[
            russh::kex::CURVE25519,
            russh::kex::CURVE25519_PRE_RFC_8731,
            russh::kex::DH_G16_SHA512,
            russh::kex::DH_G14_SHA256,
            russh::kex::ECDH_SHA2_NISTP256,
            russh::kex::ECDH_SHA2_NISTP384,
            russh::kex::ECDH_SHA2_NISTP521,
            russh::kex::DH_G14_SHA1,
            russh::kex::DH_G1_SHA1,
            russh::kex::EXTENSION_SUPPORT_AS_CLIENT,
            russh::kex::EXTENSION_OPENSSH_STRICT_KEX_AS_CLIENT,
        ]),
        key: russh::Preferred::DEFAULT.key,
        cipher: std::borrow::Cow::Borrowed(&[
            russh::cipher::CHACHA20_POLY1305,
            russh::cipher::AES_256_GCM,
            russh::cipher::AES_256_CTR,
            russh::cipher::AES_192_CTR,
            russh::cipher::AES_128_CTR,
            russh::cipher::AES_256_CBC,
            russh::cipher::AES_192_CBC,
            russh::cipher::AES_128_CBC,
            russh::cipher::TRIPLE_DES_CBC,
        ]),
        mac: russh::Preferred::DEFAULT.mac,
        compression: russh::Preferred::DEFAULT.compression,
    }
}

pub struct ActiveSshSession {
    pub session_id: String,
    pub host_id: String,
    pub input_tx: mpsc::UnboundedSender<SshInputCommand>,
}

#[derive(Default)]
pub struct SshSessionManager {
    sessions: Arc<RwLock<HashMap<String, Arc<ActiveSshSession>>>>,
}

impl SshSessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn start_session(
        &self,
        params: SshConnectParams,
        channel: Channel<SshStreamEvent>,
    ) -> Result<()> {
        let (input_tx, input_rx) = mpsc::unbounded_channel::<SshInputCommand>();
        let session_handle = Arc::new(ActiveSshSession {
            session_id: params.session_id.clone(),
            host_id: params.host_id.clone(),
            input_tx,
        });

        {
            let mut guard = self.sessions.write().await;
            if let Some(prev) = guard.insert(params.session_id.clone(), session_handle.clone()) {
                let _ = prev.input_tx.send(SshInputCommand::Disconnect);
            }
        }

        let sessions_map = self.sessions.clone();
        tokio::spawn(async move {
            let sid = params.session_id.clone();

            if let Err(err) = Self::run_ssh_session(&params, input_rx, &channel).await {
                let _ = channel.send(SshStreamEvent::State {
                    session_id: sid.clone(),
                    status: "error".to_string(),
                    message: format!("SSH 連線中斷或錯誤: {err:#}"),
                });
            }

            let mut guard = sessions_map.write().await;
            if let Some(current) = guard.get(&sid) {
                if Arc::ptr_eq(current, &session_handle) {
                    guard.remove(&sid);
                }
            }
        });

        Ok(())
    }

    async fn run_ssh_session(
        params: &SshConnectParams,
        mut input_rx: mpsc::UnboundedReceiver<SshInputCommand>,
        channel: &Channel<SshStreamEvent>,
    ) -> Result<()> {
        let sid = params.session_id.clone();
        let target_addr = format!("{}:{}", params.host_address, params.port);

        let _ = channel.send(SshStreamEvent::State {
            session_id: sid.clone(),
            status: "connecting".to_string(),
            message: format!("正在連線至 SSH 主機 {target_addr}..."),
        });

        let config = Arc::new(client::Config {
            inactivity_timeout: Some(Duration::from_secs(3600)),
            keepalive_interval: Some(Duration::from_secs(30)),
            keepalive_max: 3,
            preferred: build_compat_ssh_preferred(),
            ..Default::default()
        });

        let mut handle = timeout(
            Duration::from_secs(10),
            client::connect(config, (params.host_address.as_str(), params.port), SshClientHandler),
        )
        .await
        .context("SSH TCP 連線逾時 (10s)")?
        .with_context(|| format!("無法連線至 SSH 主機 {target_addr}"))?;

        let user = if params.username.trim().is_empty() {
            "root".to_string()
        } else {
            params.username.trim().to_string()
        };

        let mut authenticated = false;

        // 1. Try SSH Private Key authentication first if ssh_key_path is configured
        if !params.ssh_key_path.trim().is_empty() {
            let key_path = params.ssh_key_path.trim();
            let _ = channel.send(SshStreamEvent::State {
                session_id: sid.clone(),
                status: "connecting".to_string(),
                message: format!("正在使用 SSH 私鑰 ({key_path}) 驗證 {user}@{target_addr}..."),
            });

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
            let key_with_alg = PrivateKeyWithHashAlg::new(key_pair, hash_alg)
                .context("封裝 SSH 私鑰演算法失敗")?;

            authenticated = handle
                .authenticate_publickey(&user, key_with_alg)
                .await
                .context("SSH 私鑰驗證過程發生錯誤")?;
        }

        // 2. Fallback or primary Password authentication
        if !authenticated && !params.password.is_empty() {
            let _ = channel.send(SshStreamEvent::State {
                session_id: sid.clone(),
                status: "connecting".to_string(),
                message: format!("正在使用密碼驗證 {user}@{target_addr}..."),
            });

            authenticated = handle
                .authenticate_password(&user, &params.password)
                .await
                .context("SSH 密碼驗證過程發生錯誤")?;
        }

        if !authenticated {
            return Err(anyhow!(
                "SSH 認證失敗（使用者: {user}）。請確認已綁定正確的登入憑證密碼或有效的 SSH 私鑰路徑。"
            ));
        }

        let mut ssh_channel = handle
            .channel_open_session()
            .await
            .context("無法開啟 SSH Session Channel")?;

        let cols = params.cols.max(40);
        let rows = params.rows.max(12);

        ssh_channel
            .request_pty(
                false,
                "xterm-256color",
                cols,
                rows,
                0,
                0,
                &[],
            )
            .await
            .context("請求 xterm-256color PTY 終端機失敗")?;

        ssh_channel
            .request_shell(true)
            .await
            .context("啟動遠端 Shell 失敗")?;

        let _ = channel.send(SshStreamEvent::State {
            session_id: sid.clone(),
            status: "connected".to_string(),
            message: format!("已建立 SSH 連線 ({user}@{target_addr})"),
        });

        loop {
            tokio::select! {
                msg_opt = ssh_channel.wait() => {
                    match msg_opt {
                        Some(ChannelMsg::Data { ref data }) => {
                            let text = String::from_utf8_lossy(data).to_string();
                            let _ = channel.send(SshStreamEvent::Data {
                                session_id: sid.clone(),
                                data: text,
                            });
                        }
                        Some(ChannelMsg::ExtendedData { ref data, .. }) => {
                            let text = String::from_utf8_lossy(data).to_string();
                            let _ = channel.send(SshStreamEvent::Data {
                                session_id: sid.clone(),
                                data: text,
                            });
                        }
                        Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => {
                            let _ = channel.send(SshStreamEvent::State {
                                session_id: sid.clone(),
                                status: "disconnected".to_string(),
                                message: "遠端 SSH Shell 已關閉連線".to_string(),
                            });
                            break;
                        }
                        _ => {}
                    }
                }

                Some(cmd) = input_rx.recv() => {
                    match cmd {
                        SshInputCommand::Write { data } => {
                            ssh_channel
                                .data(data.as_bytes())
                                .await
                                .context("傳送 SSH 終端機輸入失敗")?;
                        }
                        SshInputCommand::Resize { cols, rows } => {
                            let _ = ssh_channel
                                .window_change(cols.max(20), rows.max(6), 0, 0)
                                .await;
                        }
                        SshInputCommand::Disconnect => {
                            let _ = ssh_channel.eof().await;
                            let _ = ssh_channel.close().await;
                            let _ = handle.disconnect(Disconnect::ByApplication, "User disconnected", "en").await;
                            let _ = channel.send(SshStreamEvent::State {
                                session_id: sid.clone(),
                                status: "disconnected".to_string(),
                                message: "已中斷 SSH 連線".to_string(),
                            });
                            break;
                        }
                    }
                }
            }
        }

        Ok(())
    }

    pub async fn send_input(&self, session_id: &str, command: SshInputCommand) -> Result<()> {
        let guard = self.sessions.read().await;
        let session = guard
            .get(session_id)
            .ok_or_else(|| anyhow!("找不到指定的 SSH Session: {session_id}"))?;
        session
            .input_tx
            .send(command)
            .map_err(|_| anyhow!("無法傳送指令至 SSH Session"))?;
        Ok(())
    }

    pub async fn close_session(&self, session_id: &str) -> Result<()> {
        let guard = self.sessions.read().await;
        if let Some(session) = guard.get(session_id) {
            let _ = session.input_tx.send(SshInputCommand::Disconnect);
        }
        Ok(())
    }
}
