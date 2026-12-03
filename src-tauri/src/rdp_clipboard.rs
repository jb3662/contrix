//! Bidirectional clipboard for embedded RDP sessions over the CLIPRDR static virtual channel
//! ([MS-RDPECLIP]), built on `ironrdp::cliprdr`: plain text and files in both directions.
//!
//! Text
//! * Remote → local: when the server announces a new clipboard (Format List), we request
//!   `CF_UNICODETEXT` (falling back to `CF_TEXT`) and write the text to the Windows clipboard.
//! * Local → remote: whenever the canvas regains focus the frontend asks for a sync; if the local
//!   clipboard changed we advertise it (Format List) and hand the data over lazily when the
//!   server requests it (Format Data Request), as the protocol intends.
//!
//! Files
//! * Local → remote: files on the local clipboard (`CF_HDROP`) are advertised as
//!   `FileGroupDescriptorW` (folders expanded). The remote pulls the bytes when the user pastes,
//!   through File Contents Requests that we answer straight from disk, so nothing is copied up front.
//! * Remote → local: a Windows clipboard can only hold files that exist on disk, so the remote files
//!   are downloaded into `%TEMP%\contrix-clipboard\…` and then put on the local clipboard as
//!   `CF_HDROP`. Small copies (≤ [`AUTO_DOWNLOAD_MAX_BYTES`]) download automatically; larger ones are
//!   offered to the user first, because copying files *within* the remote desktop also announces
//!   them to us and must not trigger a silent multi-gigabyte transfer.
//!
//! The `CliprdrBackend` callbacks run synchronously inside `ActiveStage::process`, so they only
//! forward events over a channel; the session loop then drives [`ClipboardController`], which
//! talks to the `CliprdrClient` processor through the `ActiveStage`.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Context, Result};
use ironrdp::{
    cliprdr::{
        backend::CliprdrBackend,
        is_windows_device_name,
        pdu::{
            ClipboardFileAttributes, ClipboardFormat, ClipboardFormatId, ClipboardFormatName,
            ClipboardGeneralCapabilityFlags, FileContentsFlags, FileContentsRequest, FileContentsResponse,
            FileDescriptor, FormatDataRequest, FormatDataResponse, LockDataId, OwnedFormatDataResponse,
        },
        CliprdrClient,
    },
    session::ActiveStage,
};
use tokio::sync::mpsc::UnboundedSender;

/// Remote copies up to this size are downloaded without asking.
const AUTO_DOWNLOAD_MAX_BYTES: u64 = 100 * 1024 * 1024;
/// …and up to this many files.
const AUTO_DOWNLOAD_MAX_FILES: usize = 500;
/// Bytes requested per File Contents Request when downloading.
const DOWNLOAD_CHUNK: u32 = 1024 * 1024;
/// Upper bound for a single range the remote may ask us for (defensive).
const MAX_SERVED_CHUNK: u32 = 8 * 1024 * 1024;
/// Upper bound on entries advertised for one local copy (deep folder trees).
const MAX_LOCAL_ENTRIES: usize = 20_000;
/// Wire file name limit ([MS-RDPECLIP] 2.2.5.2.3.1): 260 UTF-16 units including the terminator.
const MAX_WIRE_NAME_CHARS: usize = 259;
/// Minimum interval between progress notifications to the UI.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
/// Downloaded clipboard folders older than this are removed when a new download starts.
const TEMP_RETENTION: Duration = Duration::from_secs(24 * 60 * 60);

/// Events forwarded from the CLIPRDR backend callbacks to the session loop.
#[derive(Debug)]
pub enum ClipboardEvent {
    /// Server finished initialization and wants our format list.
    RequestFormatList,
    /// Capabilities agreed with the server.
    Capabilities(ClipboardGeneralCapabilityFlags),
    /// Remote clipboard changed; the formats it offers.
    RemoteCopy(Vec<ClipboardFormat>),
    /// Remote wants our clipboard data in this format.
    DataRequest(ClipboardFormatId),
    /// Remote clipboard data arrived (`None` when the server reported an error).
    DataResponse(Option<Vec<u8>>),
    /// The remote's file list (answer to our FileGroupDescriptorW paste request).
    RemoteFileList { files: Vec<FileDescriptor>, lock: Option<u32> },
    /// Remote wants bytes (or the size) of one of the files we advertised.
    FileContentsRequest(FileContentsRequest),
    /// Bytes (or a size) of a remote file we asked for.
    FileContentsResponse { stream_id: u32, data: Option<Vec<u8>> },
    /// Remote locked / unlocked our advertised file list snapshot.
    Lock(u32),
    Unlock(u32),
}

#[derive(Debug)]
struct ChannelBackend {
    tx: UnboundedSender<ClipboardEvent>,
    temp_dir: String,
}

ironrdp::core::impl_as_any!(ChannelBackend);

impl CliprdrBackend for ChannelBackend {
    fn temporary_directory(&self) -> &str {
        &self.temp_dir
    }

    fn client_capabilities(&self) -> ClipboardGeneralCapabilityFlags {
        ClipboardGeneralCapabilityFlags::USE_LONG_FORMAT_NAMES
            | ClipboardGeneralCapabilityFlags::STREAM_FILECLIP_ENABLED
            | ClipboardGeneralCapabilityFlags::FILECLIP_NO_FILE_PATHS
            | ClipboardGeneralCapabilityFlags::CAN_LOCK_CLIPDATA
            | ClipboardGeneralCapabilityFlags::HUGE_FILE_SUPPORT_ENABLED
    }

    fn on_ready(&mut self) {}

    fn on_request_format_list(&mut self) {
        let _ = self.tx.send(ClipboardEvent::RequestFormatList);
    }

    fn on_process_negotiated_capabilities(&mut self, capabilities: ClipboardGeneralCapabilityFlags) {
        let _ = self.tx.send(ClipboardEvent::Capabilities(capabilities));
    }

    fn on_remote_copy(&mut self, available_formats: &[ClipboardFormat]) {
        let _ = self.tx.send(ClipboardEvent::RemoteCopy(available_formats.to_vec()));
    }

    fn on_format_data_request(&mut self, request: FormatDataRequest) {
        let _ = self.tx.send(ClipboardEvent::DataRequest(request.format));
    }

    fn on_format_data_response(&mut self, response: FormatDataResponse<'_>) {
        let data = (!response.is_error()).then(|| response.data().to_vec());
        let _ = self.tx.send(ClipboardEvent::DataResponse(data));
    }

    fn on_file_contents_request(&mut self, request: FileContentsRequest) {
        let _ = self.tx.send(ClipboardEvent::FileContentsRequest(request));
    }

    fn on_file_contents_response(&mut self, response: FileContentsResponse<'_>) {
        let data = (!response.is_error()).then(|| response.data().to_vec());
        let _ = self.tx.send(ClipboardEvent::FileContentsResponse {
            stream_id: response.stream_id(),
            data,
        });
    }

    fn on_lock(&mut self, data_id: LockDataId) {
        let _ = self.tx.send(ClipboardEvent::Lock(data_id.0));
    }

    fn on_unlock(&mut self, data_id: LockDataId) {
        let _ = self.tx.send(ClipboardEvent::Unlock(data_id.0));
    }

    fn on_remote_file_list(&mut self, files: &[FileDescriptor], clip_data_id: Option<u32>) {
        let _ = self.tx.send(ClipboardEvent::RemoteFileList {
            files: files.to_vec(),
            lock: clip_data_id,
        });
    }
}

/// Creates the CLIPRDR static channel processor to attach to the `ClientConnector`.
pub fn new_cliprdr_client(tx: UnboundedSender<ClipboardEvent>) -> CliprdrClient {
    CliprdrClient::new(Box::new(ChannelBackend {
        tx,
        temp_dir: std::env::temp_dir().to_string_lossy().into_owned(),
    }))
}

/* ---------------- Local clipboard access ---------------- */

fn read_local_text() -> Option<String> {
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.get_text())
        .ok()
        .filter(|text| !text.is_empty())
}

fn write_local_text(text: &str) -> Result<()> {
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.set_text(text.to_owned()))
        .map_err(|e| anyhow!("寫入本機剪貼簿失敗: {e}"))
}

fn read_local_files() -> Option<Vec<PathBuf>> {
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.get().file_list())
        .ok()
        .filter(|files| !files.is_empty())
}

fn write_local_files(paths: &[PathBuf]) -> Result<()> {
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.set().file_list(paths))
        .map_err(|e| anyhow!("寫入本機剪貼簿檔案失敗: {e}"))
}

/* ---------------- UI notifications ---------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferDirection {
    /// Remote → local.
    Download,
    /// Local → remote.
    Upload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferState {
    /// Remote copied a large set of files; waiting for the user to accept the download.
    Offer,
    Progress,
    Done,
    Cancelled,
    Error,
}

/// File transfer status for the UI.
#[derive(Debug, Clone)]
pub struct FileTransferStatus {
    pub direction: TransferDirection,
    pub state: TransferState,
    pub file_count: usize,
    pub done_bytes: u64,
    pub total_bytes: u64,
    /// Current file name while transferring, or the error message.
    pub detail: Option<String>,
}

#[derive(Debug, Clone)]
pub enum ClipboardNotice {
    /// Characters copied from the remote into the local clipboard.
    TextReceived(usize),
    Files(FileTransferStatus),
}

/// What the session loop must do after handling a clipboard step.
#[derive(Default)]
pub struct ClipboardOutcome {
    /// Encoded frames to send on the wire (through `RdpLink`), in order.
    pub frames: Vec<Vec<u8>>,
    /// Notifications for the UI.
    pub notices: Vec<ClipboardNotice>,
}

impl ClipboardOutcome {
    fn push_frame(&mut self, frame: Vec<u8>) {
        if !frame.is_empty() {
            self.frames.push(frame);
        }
    }
}

/* ---------------- Remote → local download ---------------- */

struct DownloadFile {
    index: i32,
    path: PathBuf,
    name: String,
    size: Option<u64>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PendingKind {
    Size,
    Range(u32),
}

struct Download {
    /// Folder holding this copy's files under `%TEMP%\contrix-clipboard`.
    root: PathBuf,
    files: Vec<DownloadFile>,
    /// Root-level entries, placed on the local clipboard when done.
    top_level: Vec<PathBuf>,
    lock: Option<u32>,
    current: usize,
    offset: u64,
    handle: Option<File>,
    pending: Option<(u32, PendingKind)>,
    entry_count: usize,
    total_bytes: u64,
    done_bytes: u64,
    last_progress: Instant,
}

/// A large remote copy waiting for the user's go-ahead.
struct DownloadOffer {
    files: Vec<FileDescriptor>,
    lock: Option<u32>,
}

/* ---------------- Local → remote upload ---------------- */

/// Local files backing one advertised file list; index = `lindex` on the wire.
/// `None` entries are directories (nothing to read).
type LocalFileTable = Arc<Vec<Option<PathBuf>>>;

struct UploadOffer {
    /// Clipboard selection this offer was built from (to detect changes).
    selection: Vec<PathBuf>,
    table: LocalFileTable,
    file_count: usize,
    total_bytes: u64,
    served_bytes: u64,
    last_progress: Instant,
    finished: bool,
}

/* ---------------- Controller ---------------- */

/// Per-session clipboard state driven by the session loop.
pub struct ClipboardController {
    session_id: String,
    /// Server agreed to file streaming (`CB_STREAM_FILECLIP_ENABLED`).
    file_streaming: bool,
    /// Text currently advertised to the remote (served on Format Data Request).
    advertised: Option<String>,
    /// Last text exchanged in either direction; prevents echoing remote copies back.
    last_synced: Option<String>,
    /// Last file selection exchanged in either direction (same purpose for files).
    last_synced_files: Option<Vec<PathBuf>>,
    /// Format requested from the remote and awaiting a Format Data Response.
    pending_paste: Option<ClipboardFormatId>,
    upload: Option<UploadOffer>,
    /// Snapshots of the advertised file table taken when the remote locks it.
    locked_tables: HashMap<u32, LocalFileTable>,
    download: Option<Download>,
    offer: Option<DownloadOffer>,
    next_stream_id: u32,
}

impl ClipboardController {
    pub fn new(session_id: &str) -> Self {
        Self {
            session_id: session_id.to_string(),
            file_streaming: false,
            advertised: None,
            last_synced: None,
            last_synced_files: None,
            pending_paste: None,
            upload: None,
            locked_tables: HashMap::new(),
            download: None,
            offer: None,
            next_stream_id: 1,
        }
    }

    /// Handles one event coming from the CLIPRDR backend.
    pub fn handle_event(&mut self, event: ClipboardEvent, stage: &mut ActiveStage) -> Result<ClipboardOutcome> {
        let mut out = ClipboardOutcome::default();
        match event {
            ClipboardEvent::RequestFormatList => {
                // Initialization must always answer with a format list (possibly empty). File lists
                // can only be advertised once the channel is ready, so start with text.
                let text = read_local_text();
                self.advertise_text(stage, text, true, &mut out)?;
            }
            ClipboardEvent::Capabilities(flags) => {
                self.file_streaming = flags.contains(ClipboardGeneralCapabilityFlags::STREAM_FILECLIP_ENABLED);
            }
            ClipboardEvent::RemoteCopy(formats) => self.on_remote_copy(stage, formats, &mut out)?,
            ClipboardEvent::DataRequest(format) => {
                let response = match (&self.advertised, format) {
                    (Some(text), ClipboardFormatId::CF_UNICODETEXT) => OwnedFormatDataResponse::new_unicode_string(text),
                    (Some(text), ClipboardFormatId::CF_TEXT) => OwnedFormatDataResponse::new_string(text),
                    _ => OwnedFormatDataResponse::new_error(),
                };
                let messages = cliprdr_mut(stage)?
                    .submit_format_data(response)
                    .map_err(|e| anyhow!("剪貼簿 submit_format_data 失敗: {e}"))?;
                out.push_frame(encode(stage, messages)?);
            }
            ClipboardEvent::DataResponse(data) => {
                let format = self.pending_paste.take();
                let Some(bytes) = data else {
                    return Ok(out);
                };
                let response = FormatDataResponse::new_data(bytes);
                let decoded = match format {
                    Some(ClipboardFormatId::CF_TEXT) => response.to_string(),
                    _ => response.to_unicode_string(),
                };
                let text = decoded.map_err(|e| anyhow!("解碼遠端剪貼簿文字失敗: {e}"))?;
                if text.is_empty() {
                    return Ok(out);
                }
                write_local_text(&text)?;
                out.notices.push(ClipboardNotice::TextReceived(text.chars().count()));
                self.last_synced = Some(text);
                self.last_synced_files = None;
            }
            ClipboardEvent::RemoteFileList { files, lock } => {
                self.pending_paste = None;
                self.on_remote_file_list(stage, files, lock, &mut out)?;
            }
            ClipboardEvent::FileContentsRequest(request) => self.serve_file_contents(stage, request, &mut out)?,
            ClipboardEvent::FileContentsResponse { stream_id, data } => {
                self.on_file_contents_response(stage, stream_id, data, &mut out)?
            }
            ClipboardEvent::Lock(id) => {
                if let Some(upload) = &self.upload {
                    self.locked_tables.insert(id, upload.table.clone());
                }
            }
            ClipboardEvent::Unlock(id) => {
                self.locked_tables.remove(&id);
            }
        }
        self.drive_timeouts(stage, &mut out);
        Ok(out)
    }

    /// Advertises the local clipboard to the remote if it changed since the last exchange.
    /// Called when the RDP canvas regains focus.
    pub fn sync_local(&mut self, stage: &mut ActiveStage) -> Result<ClipboardOutcome> {
        let mut out = ClipboardOutcome::default();
        if self.file_streaming {
            if let Some(selection) = read_local_files() {
                let unchanged = self.last_synced_files.as_ref() == Some(&selection)
                    || self.upload.as_ref().is_some_and(|u| u.selection == selection);
                if !unchanged {
                    self.advertise_files(stage, selection, &mut out)?;
                }
                return Ok(out);
            }
        }
        let text = read_local_text();
        if text.is_some() && text != self.last_synced && text != self.advertised {
            self.advertise_text(stage, text, false, &mut out)?;
        }
        self.drive_timeouts(stage, &mut out);
        Ok(out)
    }

    /// User accepted a large remote copy.
    pub fn accept_download(&mut self, stage: &mut ActiveStage) -> Result<ClipboardOutcome> {
        let mut out = ClipboardOutcome::default();
        if let Some(offer) = self.offer.take() {
            self.start_download(stage, offer.files, offer.lock, &mut out)?;
        }
        Ok(out)
    }

    /// User cancelled the transfer card: abandon an offer or a running download.
    pub fn cancel_transfer(&mut self) -> ClipboardOutcome {
        let mut out = ClipboardOutcome::default();
        self.offer = None;
        if let Some(download) = self.download.take() {
            out.notices.push(download.status(TransferState::Cancelled, None));
            let _ = fs::remove_dir_all(&download.root);
        }
        out
    }

    /* ----- text ----- */

    fn advertise_text(
        &mut self,
        stage: &mut ActiveStage,
        text: Option<String>,
        always: bool,
        out: &mut ClipboardOutcome,
    ) -> Result<()> {
        let formats: Vec<ClipboardFormat> = if text.is_some() {
            vec![
                ClipboardFormat::new(ClipboardFormatId::CF_UNICODETEXT),
                ClipboardFormat::new(ClipboardFormatId::CF_TEXT),
            ]
        } else if always {
            Vec::new()
        } else {
            return Ok(());
        };

        let messages = cliprdr_mut(stage)?
            .initiate_copy(&formats)
            .map_err(|e| anyhow!("剪貼簿 initiate_copy 失敗: {e}"))?;
        out.push_frame(encode(stage, messages)?);
        self.last_synced = text.clone();
        self.advertised = text;
        // A text copy replaces any advertised file list (initiate_copy clears it).
        self.upload = None;
        self.last_synced_files = None;
        Ok(())
    }

    /* ----- remote → local ----- */

    fn on_remote_copy(
        &mut self,
        stage: &mut ActiveStage,
        formats: Vec<ClipboardFormat>,
        out: &mut ClipboardOutcome,
    ) -> Result<()> {
        // The remote clipboard changed: whatever we were fetching from it is stale.
        self.offer = None;
        if let Some(download) = self.download.take() {
            out.notices.push(download.status(TransferState::Cancelled, None));
            let _ = fs::remove_dir_all(&download.root);
        }

        let file_list = formats.iter().find(|f| {
            f.name()
                .is_some_and(|n| n.value() == ClipboardFormatName::FILE_LIST.value())
        });
        let wanted = if let (true, Some(f)) = (self.file_streaming, file_list) {
            // Files win over any text representation offered alongside them.
            Some(f.id())
        } else {
            [ClipboardFormatId::CF_UNICODETEXT, ClipboardFormatId::CF_TEXT]
                .into_iter()
                .find(|id| formats.iter().any(|f| f.id() == *id))
        };
        let Some(format) = wanted else {
            return Ok(());
        };

        self.pending_paste = Some(format);
        let messages = cliprdr_mut(stage)?
            .initiate_paste(format)
            .map_err(|e| anyhow!("剪貼簿 initiate_paste 失敗: {e}"))?;
        out.push_frame(encode(stage, messages)?);
        Ok(())
    }

    fn on_remote_file_list(
        &mut self,
        stage: &mut ActiveStage,
        files: Vec<FileDescriptor>,
        lock: Option<u32>,
        out: &mut ClipboardOutcome,
    ) -> Result<()> {
        let regular: Vec<&FileDescriptor> = files.iter().filter(|f| !is_directory(f)).collect();
        if regular.is_empty() && files.is_empty() {
            return Ok(());
        }
        let sizes_known = regular.iter().all(|f| f.file_size.is_some());
        let total: u64 = regular.iter().filter_map(|f| f.file_size).sum();

        if sizes_known && total <= AUTO_DOWNLOAD_MAX_BYTES && regular.len() <= AUTO_DOWNLOAD_MAX_FILES {
            self.start_download(stage, files, lock, out)
        } else {
            out.notices.push(ClipboardNotice::Files(FileTransferStatus {
                direction: TransferDirection::Download,
                state: TransferState::Offer,
                file_count: regular.len(),
                done_bytes: 0,
                total_bytes: total,
                detail: None,
            }));
            self.offer = Some(DownloadOffer { files, lock });
            Ok(())
        }
    }

    fn start_download(
        &mut self,
        stage: &mut ActiveStage,
        files: Vec<FileDescriptor>,
        lock: Option<u32>,
        out: &mut ClipboardOutcome,
    ) -> Result<()> {
        let base = std::env::temp_dir().join("contrix-clipboard");
        prune_old_downloads(&base);
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let root = base.join(format!("{}-{stamp}", sanitize_component(&self.session_id)));
        fs::create_dir_all(&root).with_context(|| format!("無法建立暫存資料夾: {}", root.display()))?;

        let mut queue = Vec::new();
        let mut top_level = Vec::new();
        for (index, desc) in files.iter().enumerate() {
            let relative = safe_relative_path(desc);
            let path = root.join(&relative);
            if relative.components().count() == 1 {
                top_level.push(path.clone());
            }
            if is_directory(desc) {
                fs::create_dir_all(&path).with_context(|| format!("無法建立資料夾: {}", path.display()))?;
            } else {
                if let Some(parent) = path.parent() {
                    fs::create_dir_all(parent).ok();
                }
                queue.push(DownloadFile {
                    index: i32::try_from(index).unwrap_or(i32::MAX),
                    path,
                    name: desc.name.clone(),
                    size: desc.file_size,
                });
            }
        }

        let total_bytes = queue.iter().filter_map(|f| f.size).sum();
        let download = Download {
            root,
            entry_count: queue.len(),
            files: queue,
            top_level,
            lock,
            current: 0,
            offset: 0,
            handle: None,
            pending: None,
            total_bytes,
            done_bytes: 0,
            last_progress: Instant::now(),
        };
        out.notices.push(download.status(TransferState::Progress, None));
        self.download = Some(download);
        self.continue_download(stage, out)
    }

    /// Sends the next File Contents Request, or completes the download.
    fn continue_download(&mut self, stage: &mut ActiveStage, out: &mut ClipboardOutcome) -> Result<()> {
        loop {
            let Some(download) = self.download.as_mut() else {
                return Ok(());
            };
            if download.pending.is_some() {
                return Ok(());
            }
            let Some(file) = download.files.get(download.current) else {
                return self.finish_download(out);
            };

            let Some(size) = file.size else {
                let request = FileContentsRequest {
                    stream_id: self.next_stream_id,
                    index: file.index,
                    flags: FileContentsFlags::SIZE,
                    position: 0,
                    requested_size: 8,
                    data_id: download.lock,
                };
                download.pending = Some((self.next_stream_id, PendingKind::Size));
                self.next_stream_id = self.next_stream_id.wrapping_add(1).max(1);
                return self.send_file_request(stage, request, out);
            };

            if download.handle.is_none() {
                let handle = File::create(&file.path)
                    .with_context(|| format!("無法建立暫存檔: {}", file.path.display()))?;
                download.handle = Some(handle);
            }
            if download.offset >= size {
                // File complete (also covers empty files): move to the next one.
                download.handle = None;
                download.current += 1;
                download.offset = 0;
                continue;
            }

            let chunk = u32::try_from((size - download.offset).min(u64::from(DOWNLOAD_CHUNK))).unwrap_or(DOWNLOAD_CHUNK);
            let request = FileContentsRequest {
                stream_id: self.next_stream_id,
                index: file.index,
                flags: FileContentsFlags::RANGE,
                position: download.offset,
                requested_size: chunk,
                data_id: download.lock,
            };
            download.pending = Some((self.next_stream_id, PendingKind::Range(chunk)));
            self.next_stream_id = self.next_stream_id.wrapping_add(1).max(1);
            return self.send_file_request(stage, request, out);
        }
    }

    fn send_file_request(
        &mut self,
        stage: &mut ActiveStage,
        request: FileContentsRequest,
        out: &mut ClipboardOutcome,
    ) -> Result<()> {
        let result = cliprdr_mut(stage)?
            .request_file_contents(request)
            .map_err(|e| anyhow!("剪貼簿 request_file_contents 失敗: {e}"));
        match result {
            Ok(messages) => {
                out.push_frame(encode(stage, messages)?);
                Ok(())
            }
            Err(e) => {
                self.fail_download(out, &e.to_string());
                Ok(())
            }
        }
    }

    fn on_file_contents_response(
        &mut self,
        stage: &mut ActiveStage,
        stream_id: u32,
        data: Option<Vec<u8>>,
        out: &mut ClipboardOutcome,
    ) -> Result<()> {
        let Some(download) = self.download.as_mut() else {
            return Ok(());
        };
        let Some((pending_id, kind)) = download.pending else {
            return Ok(());
        };
        if pending_id != stream_id {
            return Ok(());
        }
        download.pending = None;

        let Some(data) = data else {
            let name = download.files.get(download.current).map(|f| f.name.clone()).unwrap_or_default();
            self.fail_download(out, &format!("遠端拒絕讀取檔案: {name}"));
            return Ok(());
        };

        match kind {
            PendingKind::Size => {
                let size = data.get(..8).and_then(|b| b.try_into().ok()).map(u64::from_le_bytes);
                let Some(size) = size else {
                    self.fail_download(out, "遠端回傳的檔案大小格式錯誤");
                    return Ok(());
                };
                if let Some(file) = download.files.get_mut(download.current) {
                    file.size = Some(size);
                }
                download.total_bytes += size;
            }
            PendingKind::Range(_) => {
                if data.is_empty() {
                    self.fail_download(out, "遠端回傳空的檔案內容");
                    return Ok(());
                }
                let write = download.handle.as_mut().map(|h| h.write_all(&data));
                if let Some(Err(e)) = write {
                    self.fail_download(out, &format!("寫入暫存檔失敗: {e}"));
                    return Ok(());
                }
                download.offset += data.len() as u64;
                download.done_bytes += data.len() as u64;
                if download.last_progress.elapsed() >= PROGRESS_INTERVAL {
                    download.last_progress = Instant::now();
                    let name = download.files.get(download.current).map(|f| f.name.clone());
                    out.notices.push(download.status(TransferState::Progress, name));
                }
            }
        }
        self.continue_download(stage, out)
    }

    fn finish_download(&mut self, out: &mut ClipboardOutcome) -> Result<()> {
        let Some(download) = self.download.take() else {
            return Ok(());
        };
        if let Err(e) = write_local_files(&download.top_level) {
            out.notices.push(download.status(TransferState::Error, Some(e.to_string())));
            return Ok(());
        }
        // Don't advertise our own download back to the remote on the next focus.
        self.last_synced_files = Some(download.top_level.clone());
        self.last_synced = None;
        out.notices.push(download.status(TransferState::Done, None));
        Ok(())
    }

    fn fail_download(&mut self, out: &mut ClipboardOutcome, message: &str) {
        if let Some(download) = self.download.take() {
            out.notices.push(download.status(TransferState::Error, Some(message.to_string())));
            let _ = fs::remove_dir_all(&download.root);
        }
    }

    /* ----- local → remote ----- */

    fn advertise_files(&mut self, stage: &mut ActiveStage, selection: Vec<PathBuf>, out: &mut ClipboardOutcome) -> Result<()> {
        let (descriptors, table) = build_local_file_list(&selection);
        if descriptors.is_empty() {
            return Ok(());
        }
        let file_count = table.iter().filter(|p| p.is_some()).count();
        let total_bytes = descriptors.iter().filter(|d| !is_directory(d)).filter_map(|d| d.file_size).sum();

        let messages = cliprdr_mut(stage)?
            .initiate_file_copy(descriptors)
            .map_err(|e| anyhow!("剪貼簿 initiate_file_copy 失敗: {e}"))?;
        out.push_frame(encode(stage, messages)?);

        self.advertised = None;
        self.last_synced = None;
        self.last_synced_files = Some(selection.clone());
        self.upload = Some(UploadOffer {
            selection,
            table: Arc::new(table),
            file_count,
            total_bytes,
            served_bytes: 0,
            last_progress: Instant::now(),
            finished: false,
        });
        Ok(())
    }

    fn serve_file_contents(
        &mut self,
        stage: &mut ActiveStage,
        request: FileContentsRequest,
        out: &mut ClipboardOutcome,
    ) -> Result<()> {
        let table = request
            .data_id
            .and_then(|id| self.locked_tables.get(&id).cloned())
            .or_else(|| self.upload.as_ref().map(|u| u.table.clone()));
        let path = table.as_ref().and_then(|t| {
            usize::try_from(request.index).ok().and_then(|i| t.get(i)).and_then(|p| p.clone())
        });

        let mut served = 0u64;
        let response = match path {
            None => FileContentsResponse::new_error(request.stream_id),
            Some(path) if request.flags.contains(FileContentsFlags::SIZE) => match fs::metadata(&path) {
                Ok(meta) => FileContentsResponse::new_size_response(request.stream_id, meta.len()),
                Err(_) => FileContentsResponse::new_error(request.stream_id),
            },
            Some(path) => match read_range(&path, request.position, request.requested_size.min(MAX_SERVED_CHUNK)) {
                Ok(bytes) => {
                    served = bytes.len() as u64;
                    FileContentsResponse::new_data_response(request.stream_id, bytes)
                }
                Err(_) => FileContentsResponse::new_error(request.stream_id),
            },
        };

        let messages = cliprdr_mut(stage)?
            .submit_file_contents(response)
            .map_err(|e| anyhow!("剪貼簿 submit_file_contents 失敗: {e}"))?;
        out.push_frame(encode(stage, messages)?);

        if served > 0 {
            if let Some(upload) = self.upload.as_mut() {
                if upload.finished {
                    // The remote is pasting the same files again.
                    upload.finished = false;
                    upload.served_bytes = 0;
                }
                upload.served_bytes = (upload.served_bytes + served).min(upload.total_bytes.max(1));
                let done = upload.served_bytes >= upload.total_bytes;
                if done || upload.last_progress.elapsed() >= PROGRESS_INTERVAL {
                    upload.last_progress = Instant::now();
                    upload.finished = done;
                    out.notices.push(ClipboardNotice::Files(FileTransferStatus {
                        direction: TransferDirection::Upload,
                        state: if done { TransferState::Done } else { TransferState::Progress },
                        file_count: upload.file_count,
                        done_bytes: upload.served_bytes,
                        total_bytes: upload.total_bytes,
                        detail: None,
                    }));
                }
            }
        }
        Ok(())
    }

    /// Lets the CLIPRDR processor release expired download locks.
    fn drive_timeouts(&mut self, stage: &mut ActiveStage, out: &mut ClipboardOutcome) {
        let Ok(cliprdr) = cliprdr_mut(stage) else { return };
        if let Ok(messages) = cliprdr.drive_timeouts() {
            if let Ok(frame) = encode(stage, messages) {
                out.push_frame(frame);
            }
        }
    }
}

impl Download {
    fn status(&self, state: TransferState, detail: Option<String>) -> ClipboardNotice {
        ClipboardNotice::Files(FileTransferStatus {
            direction: TransferDirection::Download,
            state,
            file_count: self.entry_count,
            done_bytes: self.done_bytes,
            total_bytes: self.total_bytes,
            detail,
        })
    }
}

/* ---------------- Helpers ---------------- */

fn cliprdr_mut(stage: &mut ActiveStage) -> Result<&mut CliprdrClient> {
    stage
        .get_svc_processor_mut::<CliprdrClient>()
        .ok_or_else(|| anyhow!("CLIPRDR 通道未建立"))
}

fn encode(
    stage: &ActiveStage,
    messages: ironrdp::cliprdr::CliprdrSvcMessages<ironrdp::cliprdr::Client>,
) -> Result<Vec<u8>> {
    stage
        .process_svc_processor_messages(messages)
        .map_err(|e| anyhow!("編碼剪貼簿訊息失敗: {e}"))
}

fn is_directory(desc: &FileDescriptor) -> bool {
    desc.attributes
        .is_some_and(|a| a.contains(ClipboardFileAttributes::DIRECTORY))
}

/// Makes one path component safe to create on Windows.
fn sanitize_component(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim_end_matches(['.', ' ']).to_string();
    let safe = if trimmed.is_empty() || trimmed == ".." { "_".to_string() } else { trimmed };
    if is_windows_device_name(&safe) {
        format!("_{safe}")
    } else {
        safe
    }
}

/// Relative path of a remote entry inside the download folder. ironrdp already strips traversal;
/// this additionally neutralises reserved device names and illegal characters per component.
fn safe_relative_path(desc: &FileDescriptor) -> PathBuf {
    let mut path = PathBuf::new();
    if let Some(dir) = &desc.relative_path {
        for part in dir.split('\\').filter(|p| !p.is_empty() && *p != "." && *p != "..") {
            path.push(sanitize_component(part));
        }
    }
    path.push(sanitize_component(&desc.name));
    path
}

fn prune_old_downloads(base: &Path) {
    let Ok(entries) = fs::read_dir(base) else { return };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > TEMP_RETENTION);
        if old {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn read_range(path: &Path, position: u64, len: u32) -> std::io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(position))?;
    let mut buf = Vec::with_capacity(len as usize);
    file.take(u64::from(len)).read_to_end(&mut buf)?;
    Ok(buf)
}

/// Windows FILETIME (100 ns ticks since 1601-01-01).
fn to_filetime(time: SystemTime) -> Option<u64> {
    const UNIX_TO_FILETIME_TICKS: u64 = 116_444_736_000_000_000;
    let since_unix = time.duration_since(UNIX_EPOCH).ok()?;
    Some(UNIX_TO_FILETIME_TICKS + (since_unix.as_nanos() / 100) as u64)
}

fn wire_name_len(name: &str, relative: Option<&str>) -> usize {
    match relative {
        Some(dir) if !dir.is_empty() => dir.chars().count() + 1 + name.chars().count(),
        _ => name.chars().count(),
    }
}

/// Expands the local clipboard selection into the wire file list (parents before children) and the
/// matching table of local paths. Entries the protocol cannot carry (names over 259 characters) are
/// skipped here, together with their subtree, so indices stay aligned with what ironrdp sends.
fn build_local_file_list(selection: &[PathBuf]) -> (Vec<FileDescriptor>, Vec<Option<PathBuf>>) {
    let mut descriptors = Vec::new();
    let mut table = Vec::new();

    fn visit(
        path: &Path,
        relative: Option<String>,
        descriptors: &mut Vec<FileDescriptor>,
        table: &mut Vec<Option<PathBuf>>,
    ) {
        if descriptors.len() >= MAX_LOCAL_ENTRIES {
            return;
        }
        let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            return;
        };
        if name.is_empty() || wire_name_len(&name, relative.as_deref()) > MAX_WIRE_NAME_CHARS {
            return;
        }
        let Ok(meta) = fs::metadata(path) else { return };

        let mut desc = FileDescriptor::new(name.clone());
        if let Some(dir) = &relative {
            desc = desc.with_relative_path(dir.clone());
        }
        if let Some(time) = meta.modified().ok().and_then(to_filetime) {
            desc = desc.with_last_write_time(time);
        }

        if meta.is_dir() {
            descriptors.push(desc.with_attributes(ClipboardFileAttributes::DIRECTORY));
            table.push(None);
            let child_relative = match &relative {
                Some(dir) => format!("{dir}\\{name}"),
                None => name,
            };
            let Ok(entries) = fs::read_dir(path) else { return };
            let mut children: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
            children.sort();
            for child in children {
                visit(&child, Some(child_relative.clone()), descriptors, table);
            }
        } else {
            descriptors.push(
                desc.with_attributes(ClipboardFileAttributes::ARCHIVE)
                    .with_file_size(meta.len()),
            );
            table.push(Some(path.to_path_buf()));
        }
    }

    for path in selection {
        visit(path, None, &mut descriptors, &mut table);
    }
    (descriptors, table)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_component_neutralises_device_names_and_illegal_chars() {
        assert_eq!(sanitize_component("CON"), "_CON");
        assert_eq!(sanitize_component("a:b*c?.txt"), "a_b_c_.txt");
        assert_eq!(sanitize_component("trailing. "), "trailing");
        assert_eq!(sanitize_component(".."), "_");
        assert_eq!(sanitize_component("報告.xlsx"), "報告.xlsx");
    }

    #[test]
    fn safe_relative_path_drops_traversal() {
        let desc = FileDescriptor::new("x.txt").with_relative_path("..\\a\\.\\b");
        assert_eq!(safe_relative_path(&desc), PathBuf::from("a").join("b").join("x.txt"));
    }

    #[test]
    fn local_file_list_orders_parents_first_and_aligns_table() {
        let root = std::env::temp_dir().join(format!("contrix-cliptest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("dir").join("sub")).unwrap();
        fs::write(root.join("dir").join("a.txt"), b"hello").unwrap();
        fs::write(root.join("dir").join("sub").join("b.txt"), b"world!").unwrap();
        fs::write(root.join("top.bin"), [0u8; 3]).unwrap();

        let (descs, table) = build_local_file_list(&[root.join("dir"), root.join("top.bin")]);
        let names: Vec<String> = descs
            .iter()
            .map(|d| match &d.relative_path {
                Some(p) => format!("{p}\\{}", d.name),
                None => d.name.clone(),
            })
            .collect();
        assert_eq!(names, ["dir", "dir\\a.txt", "dir\\sub", "dir\\sub\\b.txt", "top.bin"]);
        assert_eq!(descs.len(), table.len());
        assert!(table[0].is_none() && table[2].is_none());
        assert_eq!(descs[1].file_size, Some(5));
        assert_eq!(read_range(table[3].as_ref().unwrap(), 2, 10).unwrap(), b"rld!");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn filetime_conversion_matches_epoch_offset() {
        assert_eq!(to_filetime(UNIX_EPOCH), Some(116_444_736_000_000_000));
    }
}
