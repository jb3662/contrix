use anyhow::{anyhow, Context, Result};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use ironrdp::{
    connector::{
        self, sspi::generator::NetworkRequest, ClientConnector, ConnectorError,
        ConnectorErrorExt as _, ConnectorErrorKind, ConnectorResult, Credentials,
    },
    graphics::image_processing::PixelFormat,
    input::{Database as InputDatabase, MouseButton, MousePosition, Operation, Scancode, WheelRotations},
    pdu::{
        gcc::KeyboardType,
        input::fast_path::FastPathInputEvent,
        nego::FailureCode,
        rdp::{
            capability_sets::{BitmapCodecs, MajorPlatformType},
            client_info::{PerformanceFlags, TimezoneInfo},
        },
    },
    session::{
        image::DecodedImage, ActiveStage, ActiveStageBuilder, ActiveStageOutput,
    },
};
use ironrdp_tokio::{connect_begin, connect_finalize, mark_as_upgraded, NetworkClient, TokioFramed};

use crate::rdp_std_security::{self, RdpFramed, RdpLink, RdpStream};
use crate::rdp_clipboard::{
    new_cliprdr_client, ClipboardController, ClipboardEvent, ClipboardNotice, ClipboardOutcome, TransferDirection,
    TransferState,
};
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    pki_types::{CertificateDer, ServerName, UnixTime},
    ClientConfig, DigitallySignedStruct, SignatureScheme,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::{
    net::TcpStream,
    sync::{mpsc, Mutex, RwLock},
    time::timeout,
};
use tokio_rustls::TlsConnector;
use x509_cert::{der::Decode as _, Certificate};

/// Extracts the SubjectPublicKeyInfo raw bytes from a DER-encoded X.509 leaf certificate
/// (required by CredSSP / NLA to bind the TLS certificate public key).
fn extract_tls_server_public_key(cert_der: &[u8]) -> Result<Vec<u8>> {
    let cert = Certificate::from_der(cert_der)
        .map_err(|e| anyhow!("Failed to parse server X.509 certificate DER: {e}"))?;
    let spki = cert
        .tbs_certificate
        .subject_public_key_info
        .subject_public_key
        .as_bytes()
        .ok_or_else(|| anyhow!("Server X.509 subject_public_key bitstring is not byte-aligned"))?;
    Ok(spki.to_vec())
}

/// NetworkClient implementation for CredSSP (NLA authentication uses direct NTLM over the TLS stream).
struct DirectCredsspNetworkClient;

impl NetworkClient for DirectCredsspNetworkClient {
    async fn send(&mut self, _network_request: &NetworkRequest) -> ConnectorResult<Vec<u8>> {
        Err(ConnectorError::general(
            "External KDC/Kerberos proxy requests are not used in direct NTLM mode",
        ))
    }
}

/// Custom Rustls verifier that skips TLS certificate validation for internal/self-signed Windows Server RDP hosts.
#[derive(Debug)]
struct SkipServerVerification;

impl ServerCertVerifier for SkipServerVerification {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![
            SignatureScheme::RSA_PKCS1_SHA256,
            SignatureScheme::RSA_PKCS1_SHA384,
            SignatureScheme::RSA_PKCS1_SHA512,
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::RSA_PSS_SHA256,
            SignatureScheme::RSA_PSS_SHA384,
            SignatureScheme::RSA_PSS_SHA512,
            SignatureScheme::ED25519,
        ]
    }
}

/// Message streamed over Tauri v2 IPC `Channel` from Rust RDP session to React `<canvas>`.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RdpStreamEvent {
    State {
        session_id: String,
        status: String,
        message: String,
        width: u16,
        height: u16,
    },
    Frame {
        session_id: String,
        x: u16,
        y: u16,
        width: u16,
        height: u16,
        rgba_base64: String,
    },
    /// Text copied from the remote clipboard into the local one (only the length, for a UI notice).
    Clipboard {
        session_id: String,
        chars: usize,
    },
    /// Clipboard file transfer status (remote → local download or local → remote upload).
    ClipboardFiles {
        session_id: String,
        /// "download" | "upload"
        direction: String,
        /// "offer" | "progress" | "done" | "cancelled" | "error"
        state: String,
        file_count: usize,
        done_bytes: u64,
        total_bytes: u64,
        detail: Option<String>,
    },
}

/// Input events sent from the React `<canvas>` to the active Rust RDP session.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RdpInputCommand {
    MouseMove { x: u16, y: u16 },
    MouseButton { button: u8, pressed: bool, x: u16, y: u16 },
    MouseWheel { delta_y: i16, x: u16, y: u16 },
    KeyScancode { scancode: u16, pressed: bool, extended: bool },
    CtrlAltDel,
    AutoTypeText { text: String },
    /// Sent when the canvas regains focus: advertise the local clipboard to the remote if it changed.
    SyncLocalClipboard,
    /// User accepted a large remote file copy offered on the clipboard.
    AcceptClipboardDownload,
    /// User cancelled the clipboard file transfer card.
    CancelClipboardTransfer,
    RequestFullFrame,
    Disconnect,
}

/// Parameters required to launch an embedded RDP session.
#[derive(Debug, Clone)]
pub struct RdpConnectParams {
    pub session_id: String,
    pub host_id: String,
    pub host_name: String,
    pub host_address: String,
    pub port: u16,
    pub domain: String,
    pub username: String,
    pub password: String,
    pub width: u16,
    pub height: u16,
    pub enable_nla: bool,
    pub enable_clipboard: bool,
}

/// Per-session state maintained in Rust memory.
pub struct ActiveRdpSession {
    pub session_id: String,
    pub host_id: String,
    pub is_visible: Arc<AtomicBool>,
    pub width: u16,
    pub height: u16,
    pub framebuffer: Arc<Mutex<Vec<u8>>>,
    pub input_tx: mpsc::UnboundedSender<RdpInputCommand>,
}

#[derive(Default)]
pub struct RdpSessionManager {
    sessions: Arc<RwLock<HashMap<String, Arc<ActiveRdpSession>>>>,
}

impl RdpSessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn start_session(
        &self,
        params: RdpConnectParams,
        channel: Channel<RdpStreamEvent>,
    ) -> Result<()> {
        let width = params.width.max(640);
        let height = params.height.max(480);
        let fb_size = (width as usize) * (height as usize) * 4;
        let framebuffer = Arc::new(Mutex::new(vec![0u8; fb_size]));
        let is_visible = Arc::new(AtomicBool::new(true));
        let (input_tx, input_rx) = mpsc::unbounded_channel::<RdpInputCommand>();

        let session_handle = Arc::new(ActiveRdpSession {
            session_id: params.session_id.clone(),
            host_id: params.host_id.clone(),
            is_visible: is_visible.clone(),
            width,
            height,
            framebuffer: framebuffer.clone(),
            input_tx,
        });

        {
            let mut guard = self.sessions.write().await;
            if let Some(prev) = guard.insert(params.session_id.clone(), session_handle.clone()) {
                let _ = prev.input_tx.send(RdpInputCommand::Disconnect);
            }
        }

        let sessions_map = self.sessions.clone();
        tokio::spawn(async move {
            let sid = params.session_id.clone();

            if let Err(err) = Self::run_ironrdp_session(
                &params,
                width,
                height,
                &framebuffer,
                &is_visible,
                input_rx,
                &channel,
            )
            .await
            {
                let _ = channel.send(RdpStreamEvent::State {
                    session_id: sid.clone(),
                    status: "error".to_string(),
                    message: format!("RDP 連線中斷或錯誤: {err:#}"),
                    width,
                    height,
                });
            }

            // Only remove from map if this exact session instance is still the active one
            let mut guard = sessions_map.write().await;
            if let Some(current) = guard.get(&sid) {
                if Arc::ptr_eq(current, &session_handle) {
                    guard.remove(&sid);
                }
            }
        });

        Ok(())
    }

    /// Full real `ironrdp` protocol pipeline:
    /// 1. Direct TCP connect
    /// 2. X.224 Connection Request / Confirm (`connect_begin`)
    /// 3. TLS Upgrade with self-signed certificate bypass (`SkipServerVerification`) & Server Public Key extraction
    /// 4. CredSSP / NLA authentication & channel join (`connect_finalize`)
    /// 5. `ActiveStage` bi-directional loop: decodes remote bitmap updates into `DecodedImage` + `framebuffer`,
    ///    and encodes user mouse/keyboard inputs as `FastPathInput` PDUs.
    async fn run_ironrdp_session(
        params: &RdpConnectParams,
        width: u16,
        height: u16,
        framebuffer: &Arc<Mutex<Vec<u8>>>,
        is_visible: &Arc<AtomicBool>,
        mut input_rx: mpsc::UnboundedReceiver<RdpInputCommand>,
        channel: &Channel<RdpStreamEvent>,
    ) -> Result<()> {
        let sid = params.session_id.clone();
        let target_addr = format!("{}:{}", params.host_address, params.port);

        let _ = rustls::crypto::ring::default_provider().install_default();
        let want_credssp = params.enable_nla && !params.username.trim().is_empty();

        // CLIPRDR backend events (remote copy, data requests, ...) arrive here; the sender is attached
        // to every connection attempt as a static virtual channel when the host enables clipboard.
        let (clip_tx, mut clip_rx) = mpsc::unbounded_channel::<ClipboardEvent>();
        let clip = params.enable_clipboard.then_some(&clip_tx);
        let mut clipboard = ClipboardController::new(&sid);

        // Establish RDP connection (with automatic fallback from CredSSP/NLA to standard TLS graphical logon if NLA fails,
        // and to legacy Standard RDP Security (RC4) when the server refuses TLS altogether)
        let (mut link, connection_result) = match Self::establish_rdp_connection(
            params,
            width,
            height,
            want_credssp,
            &sid,
            &target_addr,
            channel,
            clip,
        )
        .await
        {
            Ok(res) => res,
            Err(err) if is_standard_security_only(&err) => {
                Self::establish_standard_security_connection(params, width, height, &sid, &target_addr, channel, clip)
                    .await?
            }
            Err(nla_err) if want_credssp => {
                // Automatic fallback: retry with standard TLS (`enable_credssp: false` + `autologon: true`)
                let _ = channel.send(RdpStreamEvent::State {
                    session_id: sid.clone(),
                    status: "connecting".to_string(),
                    message: format!(
                        "NLA (CredSSP) 預先驗證未通過，正在自動切換為標準 TLS 圖形登入畫面重試 ({target_addr})..."
                    ),
                    width,
                    height,
                });

                match Self::establish_rdp_connection(
                    params,
                    width,
                    height,
                    false,
                    &sid,
                    &target_addr,
                    channel,
                    clip,
                )
                .await
                {
                    Ok(fallback_res) => fallback_res,
                    Err(tls_err) if is_standard_security_only(&tls_err) => {
                        Self::establish_standard_security_connection(
                            params,
                            width,
                            height,
                            &sid,
                            &target_addr,
                            channel,
                            clip,
                        )
                        .await?
                    }
                    Err(_tls_err) => {
                        // Return original NLA error if the server strictly requires NLA and rejected standard TLS
                        return Err(nla_err);
                    }
                }
            }
            Err(err) => return Err(err),
        };

        let mut desktop_w = connection_result.desktop_size.width;
        let mut desktop_h = connection_result.desktop_size.height;
        let activation_factory = connection_result.activation_factory;

        let _ = channel.send(RdpStreamEvent::State {
            session_id: sid.clone(),
            status: "connected".to_string(),
            message: format!(
                "已通過驗證，正在接收遠端桌面畫面 {target_addr} ({desktop_w}x{desktop_h}){}...",
                if link.is_rc4() { " [Standard RDP Security / RC4]" } else { "" }
            ),
            width: desktop_w,
            height: desktop_h,
        });

        let mut image = DecodedImage::new(PixelFormat::RgbA32, desktop_w, desktop_h);
        let mut active_stage: ActiveStage = ActiveStageBuilder {
            static_channels: connection_result.static_channels,
            user_channel_id: connection_result.user_channel_id,
            io_channel_id: connection_result.io_channel_id,
            message_channel_id: connection_result.message_channel_id,
            share_id: connection_result.share_id,
            compression_type: connection_result.compression_type,
            enable_server_pointer: connection_result.enable_server_pointer,
            pointer_software_rendering: connection_result.pointer_software_rendering,
        }
        .build();
        let mut input_database = InputDatabase::new();

        loop {
            tokio::select! {
                Some(clip_event) = clip_rx.recv() => {
                    // Clipboard problems must never tear down the desktop session.
                    if let Ok(outcome) = clipboard.handle_event(clip_event, &mut active_stage) {
                        Self::apply_clipboard_outcome(outcome, &mut link, &sid, channel).await?;
                    }
                }

                frame_res = link.read_pdu() => {
                    let (action, payload) = frame_res.context("讀取遠端 RDP PDU 失敗")?;
                    let outputs = active_stage
                        .process(&mut image, action, &payload)
                        .context("ActiveStage 處理解碼失敗")?;

                    for out in outputs {
                        match out {
                            ActiveStageOutput::ResponseFrame(frame) => {
                                if !frame.is_empty() {
                                    link.write_frame(&frame)
                                        .await
                                        .context("寫入 RDP 回應封包失敗")?;
                                }
                            }
                            ActiveStageOutput::DeactivateAll => {
                                // Execute RDP Deactivation-Reactivation Sequence required by Windows Server on login/resolution switch
                                // (responses such as Confirm Active / Synchronize / Control / Font List are sent by `run_sequence`)
                                let mut box_seq = activation_factory.create();
                                link.run_sequence(&mut box_seq)
                                    .await
                                    .context("DeactivateAll 重新啟用序列失敗")?;
                                if let ironrdp::connector::connection_activation::ConnectionActivationState::Finalized {
                                    desktop_size,
                                    share_id,
                                    enable_server_pointer,
                                    pointer_software_rendering,
                                } = box_seq.connection_activation_state()
                                {
                                    desktop_w = desktop_size.width;
                                    desktop_h = desktop_size.height;
                                    image = DecodedImage::new(PixelFormat::RgbA32, desktop_w, desktop_h);
                                    {
                                        let mut fb = framebuffer.lock().await;
                                        fb.resize((desktop_w as usize) * (desktop_h as usize) * 4, 0);
                                    }
                                    active_stage.set_share_id(share_id);
                                    active_stage.set_enable_server_pointer(enable_server_pointer);
                                    active_stage.set_fastpath_processor(
                                        ironrdp::session::fast_path::ProcessorBuilder {
                                            io_channel_id: connection_result.io_channel_id,
                                            user_channel_id: connection_result.user_channel_id,
                                            share_id,
                                            enable_server_pointer,
                                            pointer_software_rendering,
                                            bulk_decompressor: None,
                                        }
                                        .build(),
                                    );
                                    let _ = channel.send(RdpStreamEvent::State {
                                        session_id: sid.clone(),
                                        status: "connected".to_string(),
                                        message: format!("已連線至 {target_addr} ({desktop_w}x{desktop_h})"),
                                        width: desktop_w,
                                        height: desktop_h,
                                    });
                                }
                            }
                            ActiveStageOutput::GraphicsUpdate(region) => {
                                let img_w = image.width() as usize;
                                let img_data = image.data();

                                let rx = region.left as usize;
                                let ry = region.top as usize;
                                let rw = (region.right.saturating_sub(region.left) as usize) + 1;
                                let rh = (region.bottom.saturating_sub(region.top) as usize) + 1;

                                if rw > 0 && rh > 0 {
                                    let mut patch = vec![0u8; rw * rh * 4];
                                    {
                                        let mut fb = framebuffer.lock().await;
                                        for row in 0..rh {
                                            let src_offset = ((ry + row) * img_w + rx) * 4;
                                            let dst_offset = row * rw * 4;
                                            let row_bytes = rw * 4;
                                            if src_offset + row_bytes <= img_data.len() {
                                                patch[dst_offset..dst_offset + row_bytes]
                                                    .copy_from_slice(&img_data[src_offset..src_offset + row_bytes]);
                                                if src_offset + row_bytes <= fb.len() {
                                                    fb[src_offset..src_offset + row_bytes]
                                                        .copy_from_slice(&img_data[src_offset..src_offset + row_bytes]);
                                                }
                                            }
                                        }
                                    }

                                    if is_visible.load(Ordering::Relaxed) {
                                        let _ = channel.send(RdpStreamEvent::Frame {
                                            session_id: sid.clone(),
                                            x: region.left,
                                            y: region.top,
                                            width: rw as u16,
                                            height: rh as u16,
                                            rgba_base64: BASE64.encode(&patch),
                                        });
                                    }
                                }
                            }
                            ActiveStageOutput::Terminate(reason) => {
                                let _ = channel.send(RdpStreamEvent::State {
                                    session_id: sid.clone(),
                                    status: "disconnected".to_string(),
                                    message: format!("遠端主機結束連線: {reason:?}"),
                                    width: desktop_w,
                                    height: desktop_h,
                                });
                                return Ok(());
                            }
                            _ => {}
                        }
                    }
                }

                Some(cmd) = input_rx.recv() => {
                    match cmd {
                        RdpInputCommand::Disconnect => {
                            let _ = channel.send(RdpStreamEvent::State {
                                session_id: sid.clone(),
                                status: "disconnected".to_string(),
                                message: "使用者主動中斷連線".to_string(),
                                width: desktop_w,
                                height: desktop_h,
                            });
                            return Ok(());
                        }
                        RdpInputCommand::RequestFullFrame => {
                            Self::push_full_frame(&sid, framebuffer, desktop_w, desktop_h, channel).await;
                        }
                        RdpInputCommand::SyncLocalClipboard => {
                            if params.enable_clipboard {
                                // Clipboard problems must never tear down the desktop session.
                                if let Ok(outcome) = clipboard.sync_local(&mut active_stage) {
                                    Self::apply_clipboard_outcome(outcome, &mut link, &sid, channel).await?;
                                }
                            }
                        }
                        RdpInputCommand::AcceptClipboardDownload => {
                            if let Ok(outcome) = clipboard.accept_download(&mut active_stage) {
                                Self::apply_clipboard_outcome(outcome, &mut link, &sid, channel).await?;
                            }
                        }
                        RdpInputCommand::CancelClipboardTransfer => {
                            let outcome = clipboard.cancel_transfer();
                            Self::apply_clipboard_outcome(outcome, &mut link, &sid, channel).await?;
                        }
                        RdpInputCommand::MouseMove { x, y } => {
                            let events: Vec<FastPathInputEvent> = input_database
                                .apply(std::iter::once(Operation::MouseMove(MousePosition { x, y })))
                                .into_iter()
                                .collect();
                            Self::process_and_send_input(
                                &mut active_stage,
                                &mut image,
                                &mut link,
                                &events,
                                &sid,
                                framebuffer,
                                is_visible,
                                channel,
                            )
                            .await?;
                        }
                        RdpInputCommand::MouseButton { button, pressed, x, y } => {
                            let btn = MouseButton::from_web_button(button).unwrap_or(MouseButton::Left);
                            let op = if pressed {
                                Operation::MouseButtonPressed(btn)
                            } else {
                                Operation::MouseButtonReleased(btn)
                            };
                            let events: Vec<FastPathInputEvent> = input_database
                                .apply([Operation::MouseMove(MousePosition { x, y }), op])
                                .into_iter()
                                .collect();
                            Self::process_and_send_input(
                                &mut active_stage,
                                &mut image,
                                &mut link,
                                &events,
                                &sid,
                                framebuffer,
                                is_visible,
                                channel,
                            )
                            .await?;
                        }
                        RdpInputCommand::MouseWheel { delta_y, x, y } => {
                            let units = if delta_y > 0 { 1 } else { -1 };
                            let events: Vec<FastPathInputEvent> = input_database
                                .apply([
                                    Operation::MouseMove(MousePosition { x, y }),
                                    Operation::WheelRotations(WheelRotations {
                                        is_vertical: true,
                                        rotation_units: units,
                                    }),
                                ])
                                .into_iter()
                                .collect();
                            Self::process_and_send_input(
                                &mut active_stage,
                                &mut image,
                                &mut link,
                                &events,
                                &sid,
                                framebuffer,
                                is_visible,
                                channel,
                            )
                            .await?;
                        }
                        RdpInputCommand::KeyScancode { scancode, pressed, extended } => {
                            let sc = Scancode::from_u8(extended, scancode as u8);
                            let op = if pressed {
                                Operation::KeyPressed(sc)
                            } else {
                                Operation::KeyReleased(sc)
                            };
                            let events: Vec<FastPathInputEvent> = input_database
                                .apply(std::iter::once(op))
                                .into_iter()
                                .collect();
                            Self::process_and_send_input(
                                &mut active_stage,
                                &mut image,
                                &mut link,
                                &events,
                                &sid,
                                framebuffer,
                                is_visible,
                                channel,
                            )
                            .await?;
                        }
                        RdpInputCommand::CtrlAltDel => {
                            let ctrl = Scancode::from_u8(false, 0x1D);
                            let alt = Scancode::from_u8(false, 0x38);
                            let del = Scancode::from_u8(true, 0x53);
                            let events: Vec<FastPathInputEvent> = input_database
                                .apply([
                                    Operation::KeyPressed(ctrl),
                                    Operation::KeyPressed(alt),
                                    Operation::KeyPressed(del),
                                    Operation::KeyReleased(del),
                                    Operation::KeyReleased(alt),
                                    Operation::KeyReleased(ctrl),
                                ])
                                .into_iter()
                                .collect();
                            Self::process_and_send_input(
                                &mut active_stage,
                                &mut image,
                                &mut link,
                                &events,
                                &sid,
                                framebuffer,
                                is_visible,
                                channel,
                            )
                            .await?;
                        }
                        RdpInputCommand::AutoTypeText { text } => {
                            for ch in text.chars() {
                                if let Some((sc, shift)) = Self::ascii_char_to_scancode(ch) {
                                    let mut ops = Vec::new();
                                    let shift_sc = Scancode::from_u8(false, 0x2A);
                                    if shift {
                                        ops.push(Operation::KeyPressed(shift_sc));
                                    }
                                    ops.push(Operation::KeyPressed(sc));
                                    ops.push(Operation::KeyReleased(sc));
                                    if shift {
                                        ops.push(Operation::KeyReleased(shift_sc));
                                    }
                                    let events: Vec<FastPathInputEvent> =
                                        input_database.apply(ops).into_iter().collect();
                                    Self::process_and_send_input(
                                        &mut active_stage,
                                        &mut image,
                                        &mut link,
                                        &events,
                                        &sid,
                                        framebuffer,
                                        is_visible,
                                        channel,
                                    )
                                    .await?;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn process_and_send_input(
        active_stage: &mut ActiveStage,
        image: &mut DecodedImage,
        link: &mut RdpLink,
        events: &[FastPathInputEvent],
        session_id: &str,
        framebuffer: &Arc<Mutex<Vec<u8>>>,
        is_visible: &Arc<AtomicBool>,
        channel: &Channel<RdpStreamEvent>,
    ) -> Result<()> {
        if events.is_empty() {
            return Ok(());
        }
        let outputs = active_stage
            .process_fastpath_input(image, events)
            .context("Failed to encode FastPathInput events")?;

        for out in outputs {
            match out {
                ActiveStageOutput::ResponseFrame(frame) => {
                    if !frame.is_empty() {
                        link.write_frame(&frame)
                            .await
                            .context("Failed to write FastPathInput PDU")?;
                    }
                }
                ActiveStageOutput::GraphicsUpdate(region) => {
                    let img_w = image.width() as usize;
                    let img_data = image.data();

                    let rx = region.left as usize;
                    let ry = region.top as usize;
                    let rw = (region.right.saturating_sub(region.left) as usize) + 1;
                    let rh = (region.bottom.saturating_sub(region.top) as usize) + 1;

                    if rw > 0 && rh > 0 {
                        let mut patch = vec![0u8; rw * rh * 4];
                        {
                            let mut fb = framebuffer.lock().await;
                            for row in 0..rh {
                                let src_offset = ((ry + row) * img_w + rx) * 4;
                                let dst_offset = row * rw * 4;
                                let row_bytes = rw * 4;
                                if src_offset + row_bytes <= img_data.len() {
                                    patch[dst_offset..dst_offset + row_bytes]
                                        .copy_from_slice(&img_data[src_offset..src_offset + row_bytes]);
                                    if src_offset + row_bytes <= fb.len() {
                                        fb[src_offset..src_offset + row_bytes]
                                            .copy_from_slice(&img_data[src_offset..src_offset + row_bytes]);
                                    }
                                }
                            }
                        }

                        if is_visible.load(Ordering::Relaxed) {
                            let _ = channel.send(RdpStreamEvent::Frame {
                                session_id: session_id.to_string(),
                                x: region.left,
                                y: region.top,
                                width: rw as u16,
                                height: rh as u16,
                                rgba_base64: BASE64.encode(&patch),
                            });
                        }
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    async fn establish_rdp_connection(
        params: &RdpConnectParams,
        width: u16,
        height: u16,
        use_credssp: bool,
        sid: &str,
        target_addr: &str,
        channel: &Channel<RdpStreamEvent>,
        clip: Option<&mpsc::UnboundedSender<ClipboardEvent>>,
    ) -> Result<(RdpLink, connector::ConnectionResult)> {
        let _ = channel.send(RdpStreamEvent::State {
            session_id: sid.to_string(),
            status: "connecting".to_string(),
            message: format!("正在連線至 {target_addr} (TCP 直連)..."),
            width,
            height,
        });

        let tcp_stream = timeout(Duration::from_secs(7), TcpStream::connect(target_addr))
            .await
            .context("TCP 連線逾時")?
            .with_context(|| format!("無法連接目標主機 {target_addr}"))?;
        let _ = tcp_stream.set_nodelay(true);
        let client_addr: SocketAddr = tcp_stream
            .local_addr()
            .unwrap_or_else(|_| "0.0.0.0:0".parse().unwrap());

        let connector_config = Self::build_connector_config(params, width, height, use_credssp);
        let mut connector = Self::attach_clipboard(ClientConnector::new(connector_config, client_addr), clip);
        let mut framed = TokioFramed::new(tcp_stream);

        let _ = channel.send(RdpStreamEvent::State {
            session_id: sid.to_string(),
            status: "connecting".to_string(),
            message: if use_credssp {
                "正在執行 X.224 與 NLA (CredSSP) 協定交握...".to_string()
            } else {
                "正在執行 X.224 與標準 TLS 圖形登入交握...".to_string()
            },
            width,
            height,
        });

        let should_upgrade = timeout(
            Duration::from_secs(10),
            connect_begin(&mut framed, &mut connector),
        )
        .await
        .context("RDP X.224 協定交握逾時 (10s)")?
        .context("RDP X.224 connect_begin 失敗")?;

        let initial_stream = framed.into_inner_no_leftover();

        let tls_config = ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(SkipServerVerification))
            .with_no_client_auth();
        let tls_connector = TlsConnector::from(Arc::new(tls_config));
        let server_name = ServerName::try_from(params.host_address.clone())
            .unwrap_or_else(|_| ServerName::try_from("rdp.local".to_string()).unwrap());

        let tls_stream = timeout(
            Duration::from_secs(10),
            tls_connector.connect(server_name, initial_stream),
        )
        .await
        .context("TLS Handshake 逾時 (10s)")?
        .context("TLS Handshake 失敗")?;

        let server_public_key = {
            let (_, tls_conn) = tls_stream.get_ref();
            let cert_der = tls_conn
                .peer_certificates()
                .and_then(|certs| certs.first())
                .ok_or_else(|| anyhow!("伺服器未提供 TLS 憑證"))?;
            extract_tls_server_public_key(cert_der.as_ref())?
        };

        let upgraded = mark_as_upgraded(should_upgrade, &mut connector);
        let mut upgraded_framed: RdpFramed = TokioFramed::new(RdpStream::Tls(Box::new(tls_stream)));

        let _ = channel.send(RdpStreamEvent::State {
            session_id: sid.to_string(),
            status: "connecting".to_string(),
            message: if use_credssp {
                format!(
                    "正在以帳號 [{}] 完成 CredSSP (NLA) 認證與頻道初始化...",
                    params.username.trim()
                )
            } else {
                "正在建立標準 TLS 遠端桌面頻道 (Autologon)...".to_string()
            },
            width,
            height,
        });

        let mut net_client = DirectCredsspNetworkClient;
        let connection_result = timeout(
            Duration::from_secs(15),
            connect_finalize(
                upgraded,
                connector,
                &mut upgraded_framed,
                &mut net_client,
                params.host_address.clone().into(),
                server_public_key,
                None,
            ),
        )
        .await
        .context("RDP 認證或頻道初始化逾時 (15s)")?
        .with_context(|| {
            if use_credssp {
                format!(
                    "RDP NLA (CredSSP) 認證失敗（使用帳號: {}）。請確認密碼是否正確，或於主機設定取消勾選「啟用 NLA (CredSSP)」改用標準 TLS 圖形登入畫面",
                    params.username.trim()
                )
            } else {
                "RDP 標準 TLS 頻道初始化失敗（遠端伺服器可能強制要求開啟 NLA 驗證，請檢查憑證帳號密碼是否正確）".to_string()
            }
        })?;

        Ok((RdpLink::new(upgraded_framed, None), connection_result))
    }

    /// Legacy hosts configured with "RDP Security Layer": no TLS / NLA, RC4 encryption
    /// ([MS-RDPBCGR] 5.3). Credentials are delivered through the encrypted Client Info PDU (autologon).
    async fn establish_standard_security_connection(
        params: &RdpConnectParams,
        width: u16,
        height: u16,
        sid: &str,
        target_addr: &str,
        channel: &Channel<RdpStreamEvent>,
        clip: Option<&mpsc::UnboundedSender<ClipboardEvent>>,
    ) -> Result<(RdpLink, connector::ConnectionResult)> {
        let _ = channel.send(RdpStreamEvent::State {
            session_id: sid.to_string(),
            status: "connecting".to_string(),
            message: format!(
                "遠端主機僅支援 Standard RDP Security，正在改用傳統 RC4 加密重新連線 ({target_addr})..."
            ),
            width,
            height,
        });

        let tcp_stream = timeout(Duration::from_secs(7), TcpStream::connect(target_addr))
            .await
            .context("TCP 連線逾時")?
            .with_context(|| format!("無法連接目標主機 {target_addr}"))?;
        let _ = tcp_stream.set_nodelay(true);
        let client_addr: SocketAddr = tcp_stream
            .local_addr()
            .unwrap_or_else(|_| "0.0.0.0:0".parse().unwrap());

        let mut connector_config = Self::build_connector_config(params, width, height, false);
        connector_config.enable_tls = false;
        let connector = Self::attach_clipboard(ClientConnector::new(connector_config, client_addr), clip);
        let framed: RdpFramed = TokioFramed::new(RdpStream::Tcp(tcp_stream));

        timeout(Duration::from_secs(20), rdp_std_security::connect(framed, connector))
            .await
            .context("Standard RDP Security (RC4) 連線逾時 (20s)")?
            .context("Standard RDP Security (RC4) 連線失敗")
    }
}

/// True when the server rejected TLS/CredSSP because it only allows Standard RDP Security.
fn is_standard_security_only(err: &anyhow::Error) -> bool {
    err.chain().any(|cause| {
        cause.downcast_ref::<ConnectorError>().is_some_and(|e| {
            matches!(e.kind(), ConnectorErrorKind::Negotiation(failure)
                if failure.code() == FailureCode::SSL_NOT_ALLOWED_BY_SERVER)
        })
    })
}

impl RdpSessionManager {
    /// Sends the clipboard frames on the wire and forwards notices to the UI.
    async fn apply_clipboard_outcome(
        outcome: ClipboardOutcome,
        link: &mut RdpLink,
        sid: &str,
        channel: &Channel<RdpStreamEvent>,
    ) -> Result<()> {
        for frame in &outcome.frames {
            link.write_frame(frame).await.context("寫入剪貼簿封包失敗")?;
        }
        for notice in outcome.notices {
            let event = match notice {
                ClipboardNotice::TextReceived(chars) => RdpStreamEvent::Clipboard {
                    session_id: sid.to_string(),
                    chars,
                },
                ClipboardNotice::Files(status) => RdpStreamEvent::ClipboardFiles {
                    session_id: sid.to_string(),
                    direction: match status.direction {
                        TransferDirection::Download => "download",
                        TransferDirection::Upload => "upload",
                    }
                    .to_string(),
                    state: match status.state {
                        TransferState::Offer => "offer",
                        TransferState::Progress => "progress",
                        TransferState::Done => "done",
                        TransferState::Cancelled => "cancelled",
                        TransferState::Error => "error",
                    }
                    .to_string(),
                    file_count: status.file_count,
                    done_bytes: status.done_bytes,
                    total_bytes: status.total_bytes,
                    detail: status.detail,
                },
            };
            let _ = channel.send(event);
        }
        Ok(())
    }

    /// Registers the CLIPRDR static virtual channel when the host enables clipboard sharing.
    fn attach_clipboard(
        connector: ClientConnector,
        clip: Option<&mpsc::UnboundedSender<ClipboardEvent>>,
    ) -> ClientConnector {
        match clip {
            Some(tx) => connector.with_static_channel(new_cliprdr_client(tx.clone())),
            None => connector,
        }
    }

    fn build_connector_config(
        params: &RdpConnectParams,
        width: u16,
        height: u16,
        use_credssp: bool,
    ) -> connector::Config {
        let domain_cleaned = params.domain.trim();
        connector::Config {
            credentials: Credentials::UsernamePassword {
                username: params.username.trim().to_string(),
                password: params.password.clone(),
            },
            // In Windows RDP/CredSSP, "." or empty means local account on the target server (domain: None)
            domain: if domain_cleaned.is_empty() || domain_cleaned == "." {
                None
            } else {
                Some(domain_cleaned.to_string())
            },
            enable_tls: true,
            enable_credssp: use_credssp,
            keyboard_type: KeyboardType::IbmEnhanced,
            keyboard_subtype: 0,
            keyboard_functional_keys_count: 12,
            keyboard_layout: 0x0409,
            ime_file_name: String::new(),
            dig_product_id: String::new(),
            desktop_size: connector::DesktopSize { width, height },
            bitmap: Some(connector::BitmapConfig {
                color_depth: 32,
                lossy_compression: false,
                codecs: BitmapCodecs::default(),
            }),
            client_build: 22631,
            client_name: "Contrix".to_string(),
            client_dir: "C:\\Windows\\System32\\mstscax.dll".to_string(),
            alternate_shell: String::new(),
            work_dir: String::new(),
            platform: MajorPlatformType::WINDOWS,
            request_data: None,
            autologon: true,
            enable_audio_playback: false,
            pointer_software_rendering: true,
            performance_flags: PerformanceFlags::ENABLE_FONT_SMOOTHING
                | PerformanceFlags::ENABLE_DESKTOP_COMPOSITION,
            desktop_scale_factor: 100,
            hardware_id: None,
            license_cache: None,
            timezone_info: TimezoneInfo::default(),
            compression_type: None,
            enable_server_pointer: true,
            multitransport_flags: None,
        }
    }

    fn ascii_char_to_scancode(ch: char) -> Option<(Scancode, bool)> {
        let (code, shift) = match ch {
            'a'..='z' => (Self::letter_scancode(ch), false),
            'A'..='Z' => (Self::letter_scancode(ch.to_ascii_lowercase()), true),
            '1' => (0x02, false),
            '!' => (0x02, true),
            '2' => (0x03, false),
            '@' => (0x03, true),
            '3' => (0x04, false),
            '#' => (0x04, true),
            '4' => (0x05, false),
            '$' => (0x05, true),
            '5' => (0x06, false),
            '%' => (0x06, true),
            '6' => (0x07, false),
            '^' => (0x07, true),
            '7' => (0x08, false),
            '&' => (0x08, true),
            '8' => (0x09, false),
            '*' => (0x09, true),
            '9' => (0x0A, false),
            '(' => (0x0A, true),
            '0' => (0x0B, false),
            ')' => (0x0B, true),
            '-' => (0x0C, false),
            '_' => (0x0C, true),
            '=' => (0x0D, false),
            '+' => (0x0D, true),
            ' ' => (0x39, false),
            '\n' | '\r' => (0x1C, false),
            '.' => (0x34, false),
            ',' => (0x33, false),
            '/' => (0x35, false),
            '|' => (0x2B, true),
            '\\' => (0x2B, false),
            ':' => (0x27, true),
            ';' => (0x27, false),
            _ => return None,
        };
        Some((Scancode::from_u8(false, code), shift))
    }

    fn letter_scancode(c: char) -> u8 {
        match c {
            'q' => 0x10,
            'w' => 0x11,
            'e' => 0x12,
            'r' => 0x13,
            't' => 0x14,
            'y' => 0x15,
            'u' => 0x16,
            'i' => 0x17,
            'o' => 0x18,
            'p' => 0x19,
            'a' => 0x1E,
            's' => 0x1F,
            'd' => 0x20,
            'f' => 0x21,
            'g' => 0x22,
            'h' => 0x23,
            'j' => 0x24,
            'k' => 0x25,
            'l' => 0x26,
            'z' => 0x2C,
            'x' => 0x2D,
            'c' => 0x2E,
            'v' => 0x2F,
            'b' => 0x30,
            'n' => 0x31,
            'm' => 0x32,
            _ => 0x39,
        }
    }

    pub async fn set_session_visibility(&self, session_id: &str, visible: bool) -> Result<()> {
        let guard = self.sessions.read().await;
        if let Some(session) = guard.get(session_id) {
            let was_visible = session.is_visible.swap(visible, Ordering::Relaxed);
            if visible && !was_visible {
                let _ = session.input_tx.send(RdpInputCommand::RequestFullFrame);
            }
        }
        Ok(())
    }

    pub async fn send_input(&self, session_id: &str, command: RdpInputCommand) -> Result<()> {
        let guard = self.sessions.read().await;
        let session = guard
            .get(session_id)
            .ok_or_else(|| anyhow!("找不到指定的 RDP Session: {session_id}"))?;
        session
            .input_tx
            .send(command)
            .map_err(|_| anyhow!("無法傳送指令至 RDP Session"))?;
        Ok(())
    }

    pub async fn close_session(&self, session_id: &str) -> Result<()> {
        let guard = self.sessions.read().await;
        if let Some(session) = guard.get(session_id) {
            let _ = session.input_tx.send(RdpInputCommand::Disconnect);
        }
        Ok(())
    }

    async fn push_full_frame(
        session_id: &str,
        framebuffer: &Arc<Mutex<Vec<u8>>>,
        width: u16,
        height: u16,
        channel: &Channel<RdpStreamEvent>,
    ) {
        let fb = framebuffer.lock().await;
        let _ = channel.send(RdpStreamEvent::Frame {
            session_id: session_id.to_string(),
            x: 0,
            y: 0,
            width,
            height,
            rgba_base64: BASE64.encode(&*fb),
        });
    }
}
