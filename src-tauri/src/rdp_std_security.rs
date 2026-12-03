//! Standard RDP Security (legacy RC4) support — [MS-RDPBCGR] section 5.3.
//!
//! `ironrdp-connector` purposely implements only TLS / CredSSP. For legacy hosts that are
//! configured with "RDP Security Layer" we drive the `ClientConnector` state machine by hand:
//!
//! 1. X.224 Connection Request with `protocol = 0` (Standard RDP Security).
//! 2. MCS Connect Initial whose Client Security Data advertises 40/56/128-bit RC4, then read the
//!    server random + server certificate (RSA public key) out of the Server Security Data.
//! 3. Let the connector run Erect Domain / Attach User / Channel Join unmodified.
//! 4. Send the Security Exchange PDU (client random encrypted with the server RSA key).
//! 5. Derive the RC4 session keys ([MS-RDPBCGR] 5.3.5) and transparently encrypt / decrypt every
//!    subsequent slow-path and fast-path PDU in [`RdpLink`], so the connector, the connection
//!    activation sequence and `ActiveStage` keep working on plain (unencrypted) PDUs.
//!
//! Incoming MACs are stripped but not verified (RC4 Standard RDP Security offers no real integrity
//! guarantees anyway); outgoing PDUs always carry a salted MAC (`SEC_SECURE_CHECKSUM`).

use std::borrow::Cow;

use anyhow::{anyhow, bail, ensure, Context, Result};
use ironrdp::{
    connector::{
        encode_x224_packet, ChannelConnectionSequence, ClientConnector, ClientConnectorState, ConnectionResult,
        Credentials, Sequence, State as _,
    },
    core::{decode, encode_vec, WriteBuf},
    pdu::{
        gcc::{
            ClientSecurityData, EncryptionLevel, EncryptionMethod, ServerCoreData, ServerEarlyCapabilityFlags,
            ServerMessageChannelData, ServerNetworkData,
        },
        mcs::{self, McsMessage},
        nego,
        rdp::{
            headers::BasicSecurityHeader,
            server_license::{cert::CertificateType, LicensePdu, ServerCertificate},
        },
        x224::{X224Data, X224},
        Action,
    },
};
use ironrdp_tokio::{bytes::BytesMut, FramedWrite as _, TokioFramed};
use md5::{Digest as _, Md5};
use num_bigint::BigUint;
use sha1::Sha1;
use std::{
    io,
    pin::Pin,
    task::{Context as TaskContext, Poll},
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::TcpStream,
};
use tokio_rustls::client::TlsStream;

/// Plain TCP (Standard RDP Security) or TLS-over-TCP stream behind one concrete type.
///
/// A concrete enum (rather than `Box<dyn AsyncRead + AsyncWrite>`) keeps the ironrdp-async GAT read
/// futures `Send` for `tokio::spawn` (trait objects there hit a rustc higher-ranked lifetime limitation).
pub enum RdpStream {
    Tcp(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for RdpStream {
    fn poll_read(self: Pin<&mut Self>, cx: &mut TaskContext<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Tcp(s) => Pin::new(s).poll_read(cx, buf),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for RdpStream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut TaskContext<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            Self::Tcp(s) => Pin::new(s).poll_write(cx, buf),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Tcp(s) => Pin::new(s).poll_flush(cx),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Tcp(s) => Pin::new(s).poll_shutdown(cx),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

pub type RdpFramed = TokioFramed<RdpStream>;

// [MS-RDPBCGR] 2.2.8.1.1.2.1 Basic Security Header flags
const SEC_EXCHANGE_PKT: u16 = 0x0001;
const SEC_TRANSPORT_REQ: u16 = 0x0002;
const SEC_ENCRYPT: u16 = 0x0008;
const SEC_LICENSE_PKT: u16 = 0x0080;
const SEC_SECURE_CHECKSUM: u16 = 0x0800;
const SEC_AUTODETECT_REQ: u16 = 0x1000;
const SEC_HEARTBEAT: u16 = 0x4000;
/// Server PDUs whose decoders in ironrdp expect the Basic Security Header to still be present.
const SEC_HEADER_IS_PART_OF_PDU: u16 = SEC_LICENSE_PKT | SEC_AUTODETECT_REQ | SEC_HEARTBEAT | SEC_TRANSPORT_REQ;

// [MS-RDPBCGR] 2.2.8.1.2 / 2.2.9.1.2 fast-path header `flags` (bits 6..7 of the first byte)
const FASTPATH_SECURE_CHECKSUM: u8 = 0x1;
const FASTPATH_ENCRYPTED: u8 = 0x2;

const MAC_LEN: usize = 8;
/// How far ahead (in keystream bytes) to look when re-synchronizing after a MAC mismatch.
const MAX_RESYNC_SKIP: usize = 8192;
const KEY_UPDATE_INTERVAL: u32 = 4096;
const PAD1: [u8; 40] = [0x36; 40];
const PAD2: [u8; 48] = [0x5C; 48];

// ---------------------------------------------------------------------------------------------
// RC4 + key schedule
// ---------------------------------------------------------------------------------------------

#[derive(Clone)]
struct Rc4 {
    s: [u8; 256],
    i: u8,
    j: u8,
}

impl Rc4 {
    fn new(key: &[u8]) -> Self {
        let mut s = [0u8; 256];
        for (idx, v) in s.iter_mut().enumerate() {
            *v = idx as u8;
        }
        let mut j = 0u8;
        for i in 0..256 {
            j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
            s.swap(i, j as usize);
        }
        Self { s, i: 0, j: 0 }
    }

    fn apply(&mut self, data: &mut [u8]) {
        for byte in data {
            self.i = self.i.wrapping_add(1);
            self.j = self.j.wrapping_add(self.s[self.i as usize]);
            self.s.swap(self.i as usize, self.j as usize);
            let k = self.s[self.s[self.i as usize].wrapping_add(self.s[self.j as usize]) as usize];
            *byte ^= k;
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum KeyStrength {
    Bits40,
    Bits56,
    Bits128,
}

impl KeyStrength {
    fn from_method(method: EncryptionMethod) -> Result<Self> {
        if method.contains(EncryptionMethod::BIT_128) {
            Ok(Self::Bits128)
        } else if method.contains(EncryptionMethod::BIT_56) {
            Ok(Self::Bits56)
        } else if method.contains(EncryptionMethod::BIT_40) {
            Ok(Self::Bits40)
        } else {
            bail!("伺服器選擇了不支援的 Standard RDP Security 加密方式: {method:?} (FIPS 未支援)")
        }
    }

    /// [MS-RDPBCGR] 5.3.5.1: reduce a 128-bit key to the negotiated strength (and apply the salt).
    fn reduce(self, key128: &[u8]) -> Vec<u8> {
        match self {
            Self::Bits128 => key128[..16].to_vec(),
            Self::Bits56 | Self::Bits40 => {
                let mut key = key128[..8].to_vec();
                self.salt(&mut key);
                key
            }
        }
    }

    fn salt(self, key: &mut [u8]) {
        match self {
            Self::Bits40 => key[..3].copy_from_slice(&[0xD1, 0x26, 0x9E]),
            Self::Bits56 => key[0] = 0xD1,
            Self::Bits128 => {}
        }
    }
}

/// SaltedHash(S, I) = MD5(S + SHA1(I + S + ClientRandom + ServerRandom))
fn salted_hash(salt: &[u8], input: &[u8], client_random: &[u8], server_random: &[u8]) -> [u8; 16] {
    let sha = Sha1::new()
        .chain_update(input)
        .chain_update(salt)
        .chain_update(client_random)
        .chain_update(server_random)
        .finalize();
    Md5::new().chain_update(salt).chain_update(sha).finalize().into()
}

/// FinalHash(K) = MD5(K + ClientRandom + ServerRandom)
fn final_hash(key: &[u8], client_random: &[u8], server_random: &[u8]) -> [u8; 16] {
    Md5::new()
        .chain_update(key)
        .chain_update(client_random)
        .chain_update(server_random)
        .finalize()
        .into()
}

/// [MS-RDPBCGR] 5.3.7.1 Non-FIPS session key update.
fn update_key(initial: &[u8], current: &[u8], strength: KeyStrength) -> Vec<u8> {
    let len = initial.len();
    let sha = Sha1::new()
        .chain_update(initial)
        .chain_update(PAD1)
        .chain_update(current)
        .finalize();
    let temp: [u8; 16] = Md5::new()
        .chain_update(initial)
        .chain_update(PAD2)
        .chain_update(sha)
        .finalize()
        .into();
    let mut new_key = temp[..len].to_vec();
    Rc4::new(&temp[..len]).apply(&mut new_key);
    strength.salt(&mut new_key);
    new_key
}

/// One direction (client→server or server→client) of the RC4 stream with its key-update bookkeeping.
struct Rc4Direction {
    initial_key: Vec<u8>,
    current_key: Vec<u8>,
    rc4: Rc4,
    /// Packets processed with the current key (reset every 4096 packets).
    use_count: u32,
    /// Packets processed in total (salted MAC "EncryptionCount").
    total_count: u32,
}

impl Rc4Direction {
    fn new(key: Vec<u8>) -> Self {
        Self {
            rc4: Rc4::new(&key),
            initial_key: key.clone(),
            current_key: key,
            use_count: 0,
            total_count: 0,
        }
    }

    fn process(&mut self, data: &mut [u8], strength: KeyStrength) {
        self.rekey_if_needed(strength);
        self.apply(data);
    }

    /// [MS-RDPBCGR] 5.3.7: update the session key every 4096 packets.
    fn rekey_if_needed(&mut self, strength: KeyStrength) {
        if self.use_count >= KEY_UPDATE_INTERVAL {
            self.current_key = update_key(&self.initial_key, &self.current_key, strength);
            self.rc4 = Rc4::new(&self.current_key);
            self.use_count = 0;
        }
    }

    fn apply(&mut self, data: &mut [u8]) {
        self.rc4.apply(data);
        self.use_count += 1;
        self.total_count = self.total_count.wrapping_add(1);
    }
}

/// Plausibility check for a decrypted fast-path update header (TS_FP_UPDATE) inside a PDU payload
/// of `payload_len` bytes — used to narrow down candidates before the (expensive) MAC check.
fn plausible_fast_path_update(head: &[u8; 4], payload_len: usize) -> bool {
    let code = head[0] & 0x0F;
    if code == 0x7 || code > 0xC {
        return false;
    }
    match head[0] >> 6 {
        0 => usize::from(u16::from_le_bytes([head[1], head[2]])) + 3 <= payload_len,
        2 => head[1] & 0x0F <= 3 && usize::from(u16::from_le_bytes([head[2], head[3]])) + 4 <= payload_len,
        _ => false,
    }
}

/// Outgoing PDU layout during the connection sequence.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutgoingKind {
    /// Share Control / Share Data / virtual channel data: no Basic Security Header yet.
    Plain,
    /// Client Info / licensing / auto-detect responses: already start with a Basic Security Header.
    WithSecurityHeader,
}

/// Negotiated Standard RDP Security (RC4) session state.
pub struct StdRdpSecurity {
    strength: KeyStrength,
    mac_key: Vec<u8>,
    encrypt: Rc4Direction,
    decrypt: Rc4Direction,
    /// SERVER_CERTIFICATE from the GCC Server Security Data, used for licensing when the
    /// Server License Request omits its own certificate ([MS-RDPELE] 2.2.2.1).
    gcc_server_cert: Vec<u8>,
}

impl StdRdpSecurity {
    /// [MS-RDPBCGR] 5.3.5.1 Non-FIPS session key generation.
    fn new(method: EncryptionMethod, client_random: &[u8; 32], server_random: &[u8; 32]) -> Result<Self> {
        let strength = KeyStrength::from_method(method)?;

        let mut pre_master_secret = [0u8; 48];
        pre_master_secret[..24].copy_from_slice(&client_random[..24]);
        pre_master_secret[24..].copy_from_slice(&server_random[..24]);

        let mut master_secret = Vec::with_capacity(48);
        for input in [&b"A"[..], b"BB", b"CCC"] {
            master_secret.extend_from_slice(&salted_hash(&pre_master_secret, input, client_random, server_random));
        }

        let mut session_key_blob = Vec::with_capacity(48);
        for input in [&b"X"[..], b"YY", b"ZZZ"] {
            session_key_blob.extend_from_slice(&salted_hash(&master_secret, input, client_random, server_random));
        }

        let mac_key128 = &session_key_blob[..16];
        let decrypt_key128 = final_hash(&session_key_blob[16..32], client_random, server_random);
        let encrypt_key128 = final_hash(&session_key_blob[32..48], client_random, server_random);

        Ok(Self {
            strength,
            mac_key: strength.reduce(mac_key128),
            encrypt: Rc4Direction::new(strength.reduce(&encrypt_key128)),
            decrypt: Rc4Direction::new(strength.reduce(&decrypt_key128)),
            gcc_server_cert: Vec::new(),
        })
    }

    /// Makes a Server License Request usable by ironrdp's licensing sequence:
    /// - injects the GCC server certificate when the request carries none (normal under Standard RDP Security);
    /// - rewrites a proprietary certificate's RSA key into the big-endian form ironrdp's
    ///   `ServerCertificate::get_public_key` actually expects (it treats the LE modulus/exponent as BE).
    /// Any other license PDU, or one that fails to decode, is returned unchanged.
    fn patch_license_request(&self, user_data: Vec<u8>) -> Vec<u8> {
        let Ok(LicensePdu::ServerLicenseRequest(mut request)) = decode::<LicensePdu>(&user_data) else {
            return user_data;
        };

        if request.server_certificate.is_none() && !self.gcc_server_cert.is_empty() {
            request.server_certificate = decode::<ServerCertificate>(&self.gcc_server_cert).ok();
        }

        if let Some(ServerCertificate {
            certificate: CertificateType::Proprietary(prop),
            ..
        }) = &mut request.server_certificate
        {
            prop.public_key.modulus.reverse();
            // ironrdp encodes the exponent via `to_le_bytes()`; byte-swap so those bytes read as big-endian.
            prop.public_key.public_exponent = prop.public_key.public_exponent.swap_bytes();
        }

        let Ok(message_size) = u16::try_from(request.size() - BasicSecurityHeader::FIXED_PART_SIZE) else {
            return user_data;
        };
        request.license_header.preamble_message_size = message_size;
        encode_vec(&LicensePdu::from(request)).unwrap_or(user_data)
    }

    /// [MS-RDPBCGR] 5.3.6.1.1 Salted MAC generation.
    fn salted_mac(&self, data: &[u8], count: u32) -> [u8; MAC_LEN] {
        self.mac(data, Some(count))
    }

    /// [MS-RDPBCGR] 5.3.6.1 MAC generation (salted when `count` is given).
    fn mac(&self, data: &[u8], count: Option<u32>) -> [u8; MAC_LEN] {
        let mut sha = Sha1::new()
            .chain_update(&self.mac_key)
            .chain_update(PAD1)
            .chain_update((data.len() as u32).to_le_bytes())
            .chain_update(data);
        if let Some(count) = count {
            sha.update(count.to_le_bytes());
        }
        let sha = sha.finalize();
        let md5 = Md5::new()
            .chain_update(&self.mac_key)
            .chain_update(PAD2)
            .chain_update(sha)
            .finalize();
        let mut mac = [0u8; MAC_LEN];
        mac.copy_from_slice(&md5[..MAC_LEN]);
        mac
    }

    /// Returns `MAC (8 bytes) + RC4(data)`.
    fn seal(&mut self, data: &[u8]) -> Vec<u8> {
        let mac = self.salted_mac(data, self.encrypt.total_count);
        let mut out = Vec::with_capacity(MAC_LEN + data.len());
        out.extend_from_slice(&mac);
        out.extend_from_slice(data);
        self.encrypt.process(&mut out[MAC_LEN..], self.strength);
        out
    }

    /// Strips the 8-byte MAC and decrypts the remainder. On a MAC mismatch the RC4 stream is
    /// re-synchronized when possible; otherwise the (unverified) plaintext is returned as-is.
    fn unseal(&mut self, data: &[u8], salted: bool, fast_path: bool) -> Result<Vec<u8>> {
        ensure!(data.len() >= MAC_LEN, "加密 PDU 長度不足 ({} bytes)", data.len());
        let (mac, cipher) = data.split_at(MAC_LEN);
        let count = self.decrypt.total_count;

        self.decrypt.rekey_if_needed(self.strength);
        let rc4_before = self.decrypt.rc4.clone();
        let mut body = cipher.to_vec();
        self.decrypt.apply(&mut body);

        if self.mac(&body, salted.then_some(count))[..] != mac[..] {
            // Some servers consume extra RC4 keystream between packets (observed: Windows skipping 6
            // bytes before a large fast-path update). Re-synchronize by scanning ahead, MAC-confirmed.
            if let Some((rc4_after, plain, matched_count)) =
                self.resync(rc4_before, mac, cipher, salted, count, fast_path)
            {
                self.decrypt.rc4 = rc4_after;
                if let Some(c) = matched_count {
                    self.decrypt.total_count = c.wrapping_add(1);
                }
                body = plain;
            }
        }
        Ok(body)
    }

    /// Scans up to [`MAX_RESYNC_SKIP`] keystream bytes past `rc4_before` for the state the server
    /// actually encrypted this packet with. Candidates are pre-filtered by a header plausibility check
    /// and accepted only when the MAC matches. Returns `(RC4 state after the packet, plaintext,
    /// matched salted count)`.
    fn resync(
        &self,
        rc4_before: Rc4,
        mac: &[u8],
        cipher: &[u8],
        salted: bool,
        count: u32,
        fast_path: bool,
    ) -> Option<(Rc4, Vec<u8>, Option<u32>)> {
        if cipher.len() < 4 {
            return None;
        }
        let mut rc4 = rc4_before;
        for _ in 0..MAX_RESYNC_SKIP {
            rc4.apply(&mut [0u8]);

            let mut head = [0u8; 4];
            head.copy_from_slice(&cipher[..4]);
            rc4.clone().apply(&mut head);
            let plausible = if fast_path {
                plausible_fast_path_update(&head, cipher.len())
            } else {
                // Share Control header: totalLength equals the PDU length.
                usize::from(u16::from_le_bytes([head[0], head[1]])) == cipher.len()
            };
            if !plausible {
                continue;
            }

            let mut after = rc4.clone();
            let mut plain = cipher.to_vec();
            after.apply(&mut plain);
            if salted {
                // Packets the server encrypted but never sent also advance its salted-MAC counter.
                for c in (0..=16u32).map(|d| count.wrapping_add(d)) {
                    if self.mac(&plain, Some(c))[..] == mac[..] {
                        return Some((after, plain, Some(c)));
                    }
                }
            } else if self.mac(&plain, None)[..] == mac[..] {
                return Some((after, plain, None));
            }
        }
        None
    }

    /// Encrypts a complete outgoing frame (TPKT/X.224 slow-path or fast-path input).
    pub fn encrypt_frame(&mut self, frame: &[u8], kind: OutgoingKind) -> Result<Vec<u8>> {
        if is_x224_frame(frame) {
            self.encrypt_slow_path(frame, kind)
        } else {
            self.encrypt_fast_path(frame)
        }
    }

    /// Decrypts a complete incoming frame and returns it in the form ironrdp expects for a
    /// non-encrypted session (security header + MAC removed, fast-path flags cleared).
    pub fn decrypt_frame(&mut self, frame: &[u8]) -> Result<Vec<u8>> {
        if is_x224_frame(frame) {
            self.decrypt_slow_path(frame)
        } else {
            self.decrypt_fast_path(frame)
        }
    }

    fn encrypt_slow_path(&mut self, frame: &[u8], kind: OutgoingKind) -> Result<Vec<u8>> {
        let McsMessage::SendDataRequest(req) = decode::<X224<McsMessage<'_>>>(frame)
            .map_err(|e| anyhow!("解析送出的 MCS PDU 失敗: {e}"))?
            .0
        else {
            return Ok(frame.to_vec());
        };

        let user_data = req.user_data.as_ref();
        let (flags, body) = match kind {
            OutgoingKind::Plain => (0u16, user_data),
            OutgoingKind::WithSecurityHeader => {
                ensure!(user_data.len() >= 4, "送出的 PDU 缺少 Basic Security Header");
                (u16::from_le_bytes([user_data[0], user_data[1]]), &user_data[4..])
            }
        };

        // Licensing PDUs are sent unencrypted (we never advertise SEC_LICENSE_ENCRYPT_SC).
        if flags & SEC_LICENSE_PKT != 0 {
            return Ok(frame.to_vec());
        }

        let sealed = self.seal(body);
        let mut new_user_data = Vec::with_capacity(4 + sealed.len());
        new_user_data.extend_from_slice(&(flags | SEC_ENCRYPT | SEC_SECURE_CHECKSUM).to_le_bytes());
        new_user_data.extend_from_slice(&0u16.to_le_bytes());
        new_user_data.extend_from_slice(&sealed);

        encode_vec(&X224(mcs::SendDataRequest {
            initiator_id: req.initiator_id,
            channel_id: req.channel_id,
            user_data: Cow::Owned(new_user_data),
        }))
        .map_err(|e| anyhow!("重新封裝加密 MCS PDU 失敗: {e}"))
    }

    fn decrypt_slow_path(&mut self, frame: &[u8]) -> Result<Vec<u8>> {
        let McsMessage::SendDataIndication(ind) = decode::<X224<McsMessage<'_>>>(frame)
            .map_err(|e| anyhow!("解析收到的 MCS PDU 失敗: {e}"))?
            .0
        else {
            return Ok(frame.to_vec());
        };

        let user_data = ind.user_data.as_ref();
        ensure!(user_data.len() >= 4, "收到的 PDU 缺少 Basic Security Header");
        let flags = u16::from_le_bytes([user_data[0], user_data[1]]);

        let body = if flags & SEC_ENCRYPT != 0 {
            self.unseal(&user_data[4..], flags & SEC_SECURE_CHECKSUM != 0, false)?
        } else {
            user_data[4..].to_vec()
        };

        let new_user_data = if flags & SEC_HEADER_IS_PART_OF_PDU != 0 {
            let mut v = Vec::with_capacity(4 + body.len());
            v.extend_from_slice(&(flags & !(SEC_ENCRYPT | SEC_SECURE_CHECKSUM)).to_le_bytes());
            v.extend_from_slice(&0u16.to_le_bytes());
            v.extend_from_slice(&body);
            if flags & SEC_LICENSE_PKT != 0 {
                self.patch_license_request(v)
            } else {
                v
            }
        } else {
            body
        };

        encode_vec(&X224(mcs::SendDataIndication {
            initiator_id: ind.initiator_id,
            channel_id: ind.channel_id,
            user_data: Cow::Owned(new_user_data),
        }))
        .map_err(|e| anyhow!("重新封裝解密 MCS PDU 失敗: {e}"))
    }

    fn encrypt_fast_path(&mut self, frame: &[u8]) -> Result<Vec<u8>> {
        let (header_len, total_len) = parse_fast_path_length(frame)?;
        let sealed = self.seal(&frame[header_len..total_len]);

        // Always use the 2-byte PER length form for simplicity.
        let new_total = 3 + sealed.len();
        ensure!(new_total <= 0x7FFF, "Fast-Path 輸入 PDU 過長 ({new_total} bytes)");

        let flags = (FASTPATH_ENCRYPTED | FASTPATH_SECURE_CHECKSUM) << 6;
        let mut out = Vec::with_capacity(new_total);
        out.push((frame[0] & 0x3F) | flags);
        out.push(0x80 | (new_total >> 8) as u8);
        out.push(new_total as u8);
        out.extend_from_slice(&sealed);
        Ok(out)
    }

    fn decrypt_fast_path(&mut self, frame: &[u8]) -> Result<Vec<u8>> {
        let flags = frame.first().map(|b| b >> 6).unwrap_or(0);
        if flags & FASTPATH_ENCRYPTED == 0 {
            return Ok(frame.to_vec());
        }

        let (header_len, total_len) = parse_fast_path_length(frame)?;
        let payload = self.unseal(&frame[header_len..total_len], flags & FASTPATH_SECURE_CHECKSUM != 0, true)?;

        let mut out = Vec::with_capacity(3 + payload.len());
        out.push(frame[0] & 0x3F);
        let short_total = 2 + payload.len();
        if short_total <= 0x7F {
            out.push(short_total as u8);
        } else {
            let long_total = 3 + payload.len();
            ensure!(long_total <= 0x7FFF, "Fast-Path 輸出 PDU 過長 ({long_total} bytes)");
            out.push(0x80 | (long_total >> 8) as u8);
            out.push(long_total as u8);
        }
        out.extend_from_slice(&payload);
        Ok(out)
    }
}

fn is_x224_frame(frame: &[u8]) -> bool {
    frame.first().is_some_and(|b| b & 0x03 == Action::X224 as u8)
}

/// Returns `(header length incl. PER length field, total PDU length)`.
fn parse_fast_path_length(frame: &[u8]) -> Result<(usize, usize)> {
    ensure!(frame.len() >= 2, "Fast-Path PDU 長度不足");
    let (header_len, total_len) = if frame[1] & 0x80 != 0 {
        ensure!(frame.len() >= 3, "Fast-Path PDU 長度不足");
        (3, (usize::from(frame[1] & 0x7F) << 8) | usize::from(frame[2]))
    } else {
        (2, usize::from(frame[1]))
    };
    ensure!(
        total_len >= header_len && total_len <= frame.len(),
        "Fast-Path PDU 長度欄位錯誤 (length={total_len}, frame={})",
        frame.len()
    );
    Ok((header_len, total_len))
}

// ---------------------------------------------------------------------------------------------
// Server certificate / RSA
// ---------------------------------------------------------------------------------------------

struct RsaPublicKey {
    n: BigUint,
    e: BigUint,
}

impl RsaPublicKey {
    /// Parses the SERVER_CERTIFICATE from Server Security Data (proprietary or X.509 chain).
    fn from_server_certificate(cert: &[u8]) -> Result<Self> {
        let cert = decode::<ServerCertificate>(cert).map_err(|e| anyhow!("解析伺服器 RDP 憑證失敗: {e}"))?;
        match cert.certificate {
            CertificateType::Proprietary(prop) => Ok(Self {
                // Proprietary modulus is little-endian (with 8 trailing zero padding bytes).
                n: BigUint::from_bytes_le(&prop.public_key.modulus),
                e: BigUint::from(prop.public_key.public_exponent),
            }),
            CertificateType::X509(chain) => {
                // pkcs1 and x509-cert share the same `der` crate, so one trait import covers both.
                use pkcs1::der::Decode as _;

                let leaf = chain
                    .certificate_array
                    .last()
                    .ok_or_else(|| anyhow!("伺服器 X.509 憑證鏈為空"))?;
                let cert = x509_cert::Certificate::from_der(leaf)
                    .map_err(|e| anyhow!("解析伺服器 X.509 憑證失敗: {e}"))?;
                let spk = cert.tbs_certificate.subject_public_key_info.subject_public_key.raw_bytes();
                let rsa = pkcs1::RsaPublicKey::from_der(spk).map_err(|e| anyhow!("解析 RSA 公鑰失敗: {e}"))?;
                Ok(Self {
                    n: BigUint::from_bytes_be(rsa.modulus.as_bytes()),
                    e: BigUint::from_bytes_be(rsa.public_exponent.as_bytes()),
                })
            }
        }
    }

    fn modulus_len(&self) -> usize {
        usize::try_from(self.n.bits().div_ceil(8)).unwrap_or(0)
    }

    /// Raw (unpadded) RSA as used by [MS-RDPBCGR] 5.3.4.1: little-endian in, little-endian out.
    fn encrypt_le(&self, data: &[u8]) -> Vec<u8> {
        let c = BigUint::from_bytes_le(data).modpow(&self.e, &self.n);
        let mut out = c.to_bytes_le();
        out.resize(self.modulus_len(), 0);
        out
    }
}

// ---------------------------------------------------------------------------------------------
// Transport wrapper used for the connection sequence and the active session
// ---------------------------------------------------------------------------------------------

/// Framed RDP transport that transparently applies Standard RDP Security when negotiated.
pub struct RdpLink {
    framed: RdpFramed,
    security: Option<StdRdpSecurity>,
}

impl RdpLink {
    pub fn new(framed: RdpFramed, security: Option<StdRdpSecurity>) -> Self {
        Self { framed, security }
    }

    pub fn is_rc4(&self) -> bool {
        self.security.is_some()
    }

    /// Reads one PDU (decrypted when RC4 is active). Cancel-safe like `Framed::read_pdu`.
    pub async fn read_pdu(&mut self) -> Result<(Action, BytesMut)> {
        let (action, bytes) = self.framed.read_pdu().await.context("讀取 RDP PDU 失敗")?;
        match &mut self.security {
            Some(sec) => Ok((action, BytesMut::from(sec.decrypt_frame(&bytes)?.as_slice()))),
            None => Ok((action, bytes)),
        }
    }

    /// Writes one complete frame produced by `ActiveStage` / connection activation.
    pub async fn write_frame(&mut self, frame: &[u8]) -> Result<()> {
        self.write_frame_as(frame, OutgoingKind::Plain).await
    }

    async fn write_frame_as(&mut self, frame: &[u8], kind: OutgoingKind) -> Result<()> {
        match &mut self.security {
            Some(sec) => {
                let encrypted = sec.encrypt_frame(frame, kind)?;
                self.framed.write_all(&encrypted).await
            }
            None => self.framed.write_all(frame).await,
        }
        .context("寫入 RDP PDU 失敗")
    }

    /// Runs one step of an ironrdp `Sequence` through this (possibly encrypted) transport.
    async fn step<S: Sequence>(&mut self, sequence: &mut S, kind: OutgoingKind, buf: &mut WriteBuf) -> Result<()> {
        buf.clear();
        let written = if let Some(hint) = sequence.next_pdu_hint() {
            // Unlike `Framed::read_by_hint`, which silently drops PDUs that don't match the hint
            // (e.g. fast-path updates arriving during connection finalization), every frame is
            // decrypted first: skipping an encrypted frame would desynchronize the RC4 stream.
            let pdu = loop {
                let (_, raw) = self.framed.read_pdu().await.context("讀取 RDP PDU 失敗")?;
                let pdu = match &mut self.security {
                    Some(sec) => sec.decrypt_frame(&raw)?,
                    None => raw.to_vec(),
                };
                if matches!(hint.find_size(&pdu), Ok(Some((true, _)))) {
                    break pdu;
                }
            };
            sequence.step(&pdu, buf)?
        } else {
            sequence.step_no_input(buf)?
        };

        if let Some(len) = written.size() {
            let frame = buf.filled()[..len].to_vec();
            self.write_frame_as(&frame, kind).await?;
        }
        Ok(())
    }

    /// Drives a sequence (e.g. Deactivation-Reactivation) to its terminal state, sending responses.
    pub async fn run_sequence<S: Sequence>(&mut self, sequence: &mut S) -> Result<()> {
        let mut buf = WriteBuf::new();
        while !sequence.state().is_terminal() {
            self.step(sequence, OutgoingKind::Plain, &mut buf).await?;
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------
// Connection sequence
// ---------------------------------------------------------------------------------------------

/// Server Security Data without ironrdp's 1024-byte certificate limit.
struct ServerSecurityInfo {
    encryption_method: EncryptionMethod,
    encryption_level: EncryptionLevel,
    server_random: Option<[u8; 32]>,
    server_cert: Vec<u8>,
}

struct ServerBlocks {
    security: ServerSecurityInfo,
    network: ServerNetworkData,
    message_channel_id: Option<u16>,
    skip_channel_join: bool,
}

// [MS-RDPBCGR] 2.2.1.4 server user data block types
const SC_CORE: u16 = 0x0C01;
const SC_SECURITY: u16 = 0x0C02;
const SC_NET: u16 = 0x0C03;
const SC_MCS_MSGCHANNEL: u16 = 0x0C04;

/// Extracts the GCC server data blocks from the MCS Connect Response payload. The blocks follow the
/// H.221 non-standard key "McDn" and a PER length inside the Conference Create Response.
fn parse_server_gcc_blocks(mcs_payload: &[u8]) -> Result<ServerBlocks> {
    let key_pos = mcs_payload
        .windows(4)
        .position(|w| w == b"McDn")
        .ok_or_else(|| anyhow!("MCS Connect Response 中找不到 GCC 使用者資料 (McDn)"))?;
    let mut pos = key_pos + 4;
    ensure!(pos < mcs_payload.len(), "MCS Connect Response GCC 資料長度不足");
    let declared_len = if mcs_payload[pos] & 0x80 != 0 {
        ensure!(pos + 1 < mcs_payload.len(), "MCS Connect Response GCC 資料長度不足");
        let len = (usize::from(mcs_payload[pos] & 0x7F) << 8) | usize::from(mcs_payload[pos + 1]);
        pos += 2;
        len
    } else {
        pos += 1;
        usize::from(mcs_payload[pos - 1])
    };
    let mut data = &mcs_payload[pos..(pos + declared_len).min(mcs_payload.len())];

    let mut security = None;
    let mut network = None;
    let mut message_channel_id = None;
    let mut skip_channel_join = false;

    while data.len() >= 4 {
        let block_type = u16::from_le_bytes([data[0], data[1]]);
        let block_len = usize::from(u16::from_le_bytes([data[2], data[3]]));
        ensure!(
            block_len >= 4 && block_len <= data.len(),
            "GCC 區塊長度錯誤 (type=0x{block_type:04X}, len={block_len})"
        );
        let body = &data[4..block_len];
        match block_type {
            SC_CORE => {
                // Only needed for the optional SKIP_CHANNELJOIN flag; be lenient if decoding fails.
                if let Ok(core) = decode::<ServerCoreData>(body) {
                    skip_channel_join = core
                        .optional_data
                        .early_capability_flags
                        .is_some_and(|f| f.contains(ServerEarlyCapabilityFlags::SKIP_CHANNELJOIN_SUPPORTED));
                }
            }
            SC_SECURITY => security = Some(parse_server_security(body)?),
            SC_NET => {
                network = Some(decode::<ServerNetworkData>(body).map_err(|e| anyhow!("解析 Server Network Data 失敗: {e}"))?)
            }
            SC_MCS_MSGCHANNEL => {
                message_channel_id = decode::<ServerMessageChannelData>(body)
                    .ok()
                    .map(|d| d.mcs_message_channel_id);
            }
            _ => {}
        }
        data = &data[block_len..];
    }

    Ok(ServerBlocks {
        security: security.ok_or_else(|| anyhow!("伺服器未提供 Server Security Data"))?,
        network: network.ok_or_else(|| anyhow!("伺服器未提供 Server Network Data"))?,
        message_channel_id,
        skip_channel_join,
    })
}

/// [MS-RDPBCGR] 2.2.1.4.3 Server Security Data (TS_UD_SC_SEC1).
fn parse_server_security(body: &[u8]) -> Result<ServerSecurityInfo> {
    let read_u32 = |at: usize| -> Result<u32> {
        let bytes = body
            .get(at..at + 4)
            .ok_or_else(|| anyhow!("Server Security Data 長度不足"))?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    };
    let encryption_method = EncryptionMethod::from_bits_retain(read_u32(0)?);
    let encryption_level = match read_u32(4)? {
        0 => EncryptionLevel::None,
        1 => EncryptionLevel::Low,
        2 => EncryptionLevel::ClientCompatible,
        3 => EncryptionLevel::High,
        4 => EncryptionLevel::Fips,
        other => bail!("未知的伺服器加密等級: {other}"),
    };

    if encryption_method.is_empty() && encryption_level == EncryptionLevel::None {
        return Ok(ServerSecurityInfo {
            encryption_method,
            encryption_level,
            server_random: None,
            server_cert: Vec::new(),
        });
    }

    let random_len = read_u32(8)? as usize;
    let cert_len = read_u32(12)? as usize;
    ensure!(random_len == 32, "server random 長度錯誤: {random_len}");
    let random = body
        .get(16..48)
        .ok_or_else(|| anyhow!("Server Security Data 長度不足 (server random)"))?;
    let cert = body
        .get(48..48 + cert_len)
        .ok_or_else(|| anyhow!("Server Security Data 長度不足 (server certificate {cert_len} bytes)"))?;

    let mut server_random = [0u8; 32];
    server_random.copy_from_slice(random);
    Ok(ServerSecurityInfo {
        encryption_method,
        encryption_level,
        server_random: Some(server_random),
        server_cert: cert.to_vec(),
    })
}

async fn read_x224(framed: &mut RdpFramed) -> Result<ironrdp_tokio::bytes::Bytes> {
    framed
        .read_by_hint(&ironrdp::pdu::X224_HINT)
        .await
        .context("讀取 X.224 PDU 失敗")
}

/// Runs the full Standard RDP Security connection sequence over a raw TCP `framed` stream.
///
/// `connector` must be freshly created (state `ConnectionInitiationSendRequest`).
pub async fn connect(mut framed: RdpFramed, mut connector: ClientConnector) -> Result<(RdpLink, ConnectionResult)> {
    // 1. X.224 Connection Request / Confirm with PROTOCOL_RDP (0)
    let cookie = match &connector.config.credentials {
        Credentials::UsernamePassword { username, .. } => Some(nego::NegoRequestData::cookie(username.clone())),
        _ => None,
    };
    let request = nego::ConnectionRequest {
        nego_data: connector.config.request_data.clone().or(cookie),
        flags: nego::RequestFlags::empty(),
        protocol: nego::SecurityProtocol::empty(),
    };
    let encoded = encode_vec(&X224(request)).map_err(|e| anyhow!("編碼 X.224 Connection Request 失敗: {e}"))?;
    framed.write_all(&encoded).await.context("送出 X.224 Connection Request 失敗")?;

    let confirm_frame = read_x224(&mut framed).await?;
    match decode::<X224<nego::ConnectionConfirm>>(&confirm_frame)
        .map_err(|e| anyhow!("解析 X.224 Connection Confirm 失敗: {e}"))?
        .0
    {
        nego::ConnectionConfirm::Response { protocol, .. } if protocol.is_standard_rdp_security() => {}
        nego::ConnectionConfirm::Response { protocol, .. } => {
            bail!("要求 Standard RDP Security，但伺服器選擇了 {protocol}")
        }
        nego::ConnectionConfirm::Failure { code } => bail!("X.224 協商失敗 (Standard RDP Security): {code:?}"),
    }

    // 2. MCS Connect Initial — let the connector build its GCC blocks, then advertise RC4 methods.
    let mut buf = WriteBuf::new();
    connector.state = ClientConnectorState::BasicSettingsExchangeSendInitial {
        selected_protocol: nego::SecurityProtocol::empty(),
    };
    connector.step_no_input(&mut buf)?;
    let ClientConnectorState::BasicSettingsExchangeWaitResponse { connect_initial } = std::mem::take(&mut connector.state)
    else {
        bail!("ClientConnector 狀態異常 (預期 BasicSettingsExchangeWaitResponse)");
    };
    let mut gcc_blocks = connect_initial.conference_create_request.gcc_blocks().clone();
    gcc_blocks.security = ClientSecurityData {
        encryption_methods: EncryptionMethod::BIT_40 | EncryptionMethod::BIT_56 | EncryptionMethod::BIT_128,
        ext_encryption_methods: 0,
    };
    let connect_initial =
        mcs::ConnectInitial::with_gcc_blocks(gcc_blocks).map_err(|e| anyhow!("建立 MCS Connect Initial 失敗: {e}"))?;
    buf.clear();
    let len = encode_x224_packet(&connect_initial, &mut buf)?;
    framed
        .write_all(&buf.filled()[..len])
        .await
        .context("送出 MCS Connect Initial 失敗")?;
    drop(connect_initial);

    // ironrdp's ServerSecurityData decoder caps the server certificate at 1024 bytes, which rejects
    // hosts that send an X.509 certificate chain. Parse the GCC blocks ourselves and advance the
    // connector straight to ChannelConnection (mirroring its BasicSettingsExchangeWaitResponse logic).
    let response_frame = read_x224(&mut framed).await?;
    let server_blocks = {
        let x224 = decode::<X224<X224Data<'_>>>(&response_frame)
            .map_err(|e| anyhow!("解析 MCS Connect Response 失敗: {e}"))?
            .0;
        parse_server_gcc_blocks(x224.data.as_ref())?
    };
    let server_security = server_blocks.security;

    connector.message_channel_id = server_blocks.message_channel_id;
    let io_channel_id = server_blocks.network.io_channel;
    let static_channel_ids = server_blocks.network.channel_ids;
    let zipped: Vec<_> = connector
        .static_channels
        .type_ids()
        .zip(static_channel_ids.iter().copied())
        .collect();
    for (channel, channel_id) in zipped {
        connector.static_channels.attach_channel_id(channel, channel_id);
    }
    connector.state = ClientConnectorState::ChannelConnection {
        io_channel_id,
        channel_connection: if server_blocks.skip_channel_join {
            ChannelConnectionSequence::skip_channel_join()
        } else {
            let mut join_channel_ids = static_channel_ids;
            join_channel_ids.extend(connector.message_channel_id);
            ChannelConnectionSequence::new(io_channel_id, join_channel_ids)
        },
    };

    // 3. Erect Domain / Attach User / Channel Join (unencrypted, handled by the connector)
    let mut link = RdpLink::new(framed, None);
    let (io_channel_id, user_channel_id) = loop {
        if let ClientConnectorState::SecureSettingsExchange {
            io_channel_id,
            user_channel_id,
        } = connector.state
        {
            break (io_channel_id, user_channel_id);
        }
        link.step(&mut connector, OutgoingKind::Plain, &mut buf).await?;
    };

    // 4./5. Security Exchange PDU + session key derivation
    if !server_security.encryption_method.is_empty() || server_security.encryption_level != EncryptionLevel::None {
        ensure!(
            server_security.encryption_level != EncryptionLevel::Fips
                && !server_security.encryption_method.contains(EncryptionMethod::FIPS),
            "伺服器要求 FIPS 加密等級，目前未支援"
        );
        let server_random = server_security
            .server_random
            .ok_or_else(|| anyhow!("伺服器未提供 server random"))?;
        let public_key = RsaPublicKey::from_server_certificate(&server_security.server_cert)?;

        let client_random: [u8; 32] = rand::random();
        let mut encrypted_random = public_key.encrypt_le(&client_random);
        encrypted_random.extend_from_slice(&[0u8; 8]);

        let mut user_data = Vec::with_capacity(8 + encrypted_random.len());
        user_data.extend_from_slice(&SEC_EXCHANGE_PKT.to_le_bytes());
        user_data.extend_from_slice(&0u16.to_le_bytes());
        user_data.extend_from_slice(&(encrypted_random.len() as u32).to_le_bytes());
        user_data.extend_from_slice(&encrypted_random);

        let exchange = encode_vec(&X224(mcs::SendDataRequest {
            initiator_id: user_channel_id,
            channel_id: io_channel_id,
            user_data: Cow::Owned(user_data),
        }))
        .map_err(|e| anyhow!("編碼 Security Exchange PDU 失敗: {e}"))?;
        link.framed
            .write_all(&exchange)
            .await
            .context("送出 Security Exchange PDU 失敗")?;

        let mut security = StdRdpSecurity::new(server_security.encryption_method, &client_random, &server_random)?;
        security.gcc_server_cert = server_security.server_cert;
        link.security = Some(security);
    }

    // 6. Client Info, licensing, capabilities exchange and finalization through the RC4 layer
    while !connector.state.is_terminal() {
        let kind = match connector.state {
            ClientConnectorState::SecureSettingsExchange { .. }
            | ClientConnectorState::ConnectTimeAutoDetection { .. }
            | ClientConnectorState::LicensingExchange { .. } => OutgoingKind::WithSecurityHeader,
            _ => OutgoingKind::Plain,
        };
        link.step(&mut connector, kind, &mut buf).await?;
    }

    let ClientConnectorState::Connected { result } = std::mem::take(&mut connector.state) else {
        bail!("ClientConnector 狀態異常 (預期 Connected)");
    };
    Ok((link, result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rc4_known_vector() {
        let mut data = *b"message";
        Rc4::new(b"key").apply(&mut data);
        assert_eq!(data, [0x66, 0x09, 0x47, 0x9E, 0x45, 0xE8, 0x1E]);
    }

    /// Builds the server-side mirror of a client security context (encrypt/decrypt keys swapped).
    fn peer_pair(method: EncryptionMethod) -> (StdRdpSecurity, StdRdpSecurity) {
        let cr = [0x11u8; 32];
        let sr = [0x22u8; 32];
        let client = StdRdpSecurity::new(method, &cr, &sr).unwrap();
        let mut server = StdRdpSecurity::new(method, &cr, &sr).unwrap();
        std::mem::swap(&mut server.encrypt, &mut server.decrypt);
        (client, server)
    }

    #[test]
    fn key_lengths_and_salt() {
        let (c40, _) = peer_pair(EncryptionMethod::BIT_40);
        assert_eq!(c40.encrypt.initial_key.len(), 8);
        assert_eq!(&c40.mac_key[..3], &[0xD1, 0x26, 0x9E]);
        let (c56, _) = peer_pair(EncryptionMethod::BIT_56);
        assert_eq!(c56.decrypt.initial_key[0], 0xD1);
        let (c128, _) = peer_pair(EncryptionMethod::BIT_128 | EncryptionMethod::BIT_40);
        assert_eq!(c128.strength, KeyStrength::Bits128);
        assert_eq!(c128.encrypt.initial_key.len(), 16);
    }

    #[test]
    fn fast_path_roundtrip_across_key_updates() {
        for method in [EncryptionMethod::BIT_40, EncryptionMethod::BIT_56, EncryptionMethod::BIT_128] {
            let (mut client, mut server) = peer_pair(method);
            for n in 0..(KEY_UPDATE_INTERVAL as usize * 2 + 10) {
                // Fast-path input/output share the same framing: header, PER length, payload.
                let payload: Vec<u8> = (0..(n % 300)).map(|i| (i ^ n) as u8).collect();
                let mut plain = vec![0x04u8];
                let total = 3 + payload.len();
                plain.extend_from_slice(&[0x80 | (total >> 8) as u8, total as u8]);
                plain.extend_from_slice(&payload);

                let encrypted = client.encrypt_frame(&plain, OutgoingKind::Plain).unwrap();
                assert_eq!(encrypted[0] >> 6, FASTPATH_ENCRYPTED | FASTPATH_SECURE_CHECKSUM);
                assert_eq!(server.salted_mac(&payload, n as u32)[..], encrypted[3..11]);

                let decrypted = server.decrypt_frame(&encrypted).unwrap();
                assert_eq!(decrypted[0], 0x04);
                let (h, t) = parse_fast_path_length(&decrypted).unwrap();
                assert_eq!(t, decrypted.len());
                assert_eq!(&decrypted[h..], payload.as_slice());
            }
            assert!(client.encrypt.current_key != client.encrypt.initial_key);
        }
    }

    fn fast_path_frame(payload_len: usize) -> Vec<u8> {
        // One plausible bitmap update: updateHeader=0x01, size=payload_len-3, then filler bytes.
        let mut payload = vec![0x01u8];
        payload.extend_from_slice(&((payload_len - 3) as u16).to_le_bytes());
        payload.extend((0..payload_len - 3).map(|i| (i * 7) as u8));
        let total = 3 + payload.len();
        let mut frame = vec![0x00, 0x80 | (total >> 8) as u8, total as u8];
        frame.extend_from_slice(&payload);
        frame
    }

    #[test]
    fn resync_recovers_from_missed_keystream_bytes() {
        let (mut client, mut server) = peer_pair(EncryptionMethod::BIT_128);
        let a = client.encrypt_frame(&fast_path_frame(20), OutgoingKind::Plain).unwrap();
        let _missed = client.encrypt_frame(&fast_path_frame(50), OutgoingKind::Plain).unwrap();
        let c_plain = fast_path_frame(300);
        let c = client.encrypt_frame(&c_plain, OutgoingKind::Plain).unwrap();
        let d_plain = fast_path_frame(1000);
        let d = client.encrypt_frame(&d_plain, OutgoingKind::Plain).unwrap();

        server.decrypt_frame(&a).unwrap();
        let c_dec = server.decrypt_frame(&c).unwrap();
        assert_eq!(&c_dec[3..], &c_plain[3..], "resynced packet must decrypt correctly");

        let d_dec = server.decrypt_frame(&d).unwrap();
        assert_eq!(&d_dec[3..], &d_plain[3..], "stream must stay in sync after resync");
    }

    #[test]
    fn slow_path_encrypt_then_decrypt() {
        let (mut client, mut server) = peer_pair(EncryptionMethod::BIT_128);
        let body = b"share-control-pdu-bytes".to_vec();
        let req = encode_vec(&X224(mcs::SendDataRequest {
            initiator_id: 1007,
            channel_id: 1003,
            user_data: Cow::Owned(body.clone()),
        }))
        .unwrap();
        let enc = client.encrypt_frame(&req, OutgoingKind::Plain).unwrap();
        let McsMessage::SendDataRequest(enc_req) = decode::<X224<McsMessage<'_>>>(&enc).unwrap().0 else {
            panic!("expected SendDataRequest");
        };
        let ud = enc_req.user_data.as_ref();
        assert_eq!(u16::from_le_bytes([ud[0], ud[1]]), SEC_ENCRYPT | SEC_SECURE_CHECKSUM);

        // Feed the same security payload back as a server indication.
        let ind = encode_vec(&X224(mcs::SendDataIndication {
            initiator_id: 1002,
            channel_id: 1003,
            user_data: Cow::Owned(ud.to_vec()),
        }))
        .unwrap();
        let dec = server.decrypt_frame(&ind).unwrap();
        let McsMessage::SendDataIndication(dec_ind) = decode::<X224<McsMessage<'_>>>(&dec).unwrap().0 else {
            panic!("expected SendDataIndication");
        };
        assert_eq!(dec_ind.user_data.as_ref(), body.as_slice());
    }

    #[test]
    fn gcc_blocks_accept_large_certificate() {
        let cert = vec![0xABu8; 1500];
        let mut sec = Vec::new();
        sec.extend_from_slice(&2u32.to_le_bytes()); // BIT_128
        sec.extend_from_slice(&2u32.to_le_bytes()); // CLIENT_COMPATIBLE
        sec.extend_from_slice(&32u32.to_le_bytes());
        sec.extend_from_slice(&(cert.len() as u32).to_le_bytes());
        sec.extend_from_slice(&[0x5Au8; 32]);
        sec.extend_from_slice(&cert);

        let mut net = Vec::new();
        net.extend_from_slice(&1003u16.to_le_bytes());
        net.extend_from_slice(&1u16.to_le_bytes());
        net.extend_from_slice(&1004u16.to_le_bytes());
        net.extend_from_slice(&0u16.to_le_bytes()); // padding (odd channel count)

        let mut blocks = Vec::new();
        for (ty, body) in [(SC_SECURITY, &sec), (SC_NET, &net)] {
            blocks.extend_from_slice(&ty.to_le_bytes());
            blocks.extend_from_slice(&((body.len() + 4) as u16).to_le_bytes());
            blocks.extend_from_slice(body);
        }
        let mut payload = vec![0x7F, 0x66, 0x82, 0x01, 0x02, 0x03];
        payload.extend_from_slice(b"McDn");
        payload.extend_from_slice(&[0x80 | (blocks.len() >> 8) as u8, blocks.len() as u8]);
        payload.extend_from_slice(&blocks);

        let parsed = parse_server_gcc_blocks(&payload).unwrap();
        assert_eq!(parsed.security.server_cert, cert);
        assert_eq!(parsed.security.server_random, Some([0x5A; 32]));
        assert_eq!(parsed.security.encryption_level, EncryptionLevel::ClientCompatible);
        assert_eq!(parsed.network.io_channel, 1003);
        assert_eq!(parsed.network.channel_ids, vec![1004]);
        assert!(parsed.message_channel_id.is_none());
    }

    #[test]
    fn license_request_gets_gcc_certificate_with_correct_key() {
        use ironrdp::pdu::rdp::{
            headers::BasicSecurityHeaderFlags,
            server_license::{
                cert::{ProprietaryCertificate, RsaPublicKey as PropKey},
                LicenseHeader, PreambleFlags, PreambleType, PreambleVersion, ProductInfo, Scope,
                ServerLicenseRequest,
            },
        };
        use pkcs1::der::Decode as _;

        // 64-byte modulus (big-endian), MSB set; proprietary form is LE + 8 zero padding bytes.
        let n_be: Vec<u8> = (0..64u8).map(|i| if i == 0 { 0xC5 } else { i.wrapping_mul(37) | 1 }).collect();
        let mut n_le = n_be.clone();
        n_le.reverse();
        n_le.extend_from_slice(&[0u8; 8]);
        let gcc_cert = encode_vec(&ServerCertificate {
            issued_permanently: false,
            certificate: CertificateType::Proprietary(ProprietaryCertificate {
                public_key: PropKey { public_exponent: 65537, modulus: n_le },
                signature: vec![0u8; 72],
            }),
        })
        .unwrap();

        let mut request = ServerLicenseRequest {
            license_header: LicenseHeader {
                security_header: BasicSecurityHeader { flags: BasicSecurityHeaderFlags::LICENSE_PKT },
                preamble_message_type: PreambleType::LicenseRequest,
                preamble_flags: PreambleFlags::empty(),
                preamble_version: PreambleVersion::V3,
                preamble_message_size: 0,
            },
            server_random: vec![0x33; 32],
            product_info: ProductInfo { version: 0x60000, company_name: "Microsoft Corporation".into(), product_id: "A02".into() },
            server_certificate: None,
            scope_list: vec![Scope("microsoft.com".into())],
        };
        request.license_header.preamble_message_size = (request.size() - 4) as u16;
        let raw = encode_vec(&LicensePdu::from(request)).unwrap();

        let (mut sec, _) = peer_pair(EncryptionMethod::BIT_128);
        sec.gcc_server_cert = gcc_cert;
        let patched = sec.patch_license_request(raw);

        let LicensePdu::ServerLicenseRequest(req) = decode::<LicensePdu>(&patched).unwrap() else {
            panic!("expected ServerLicenseRequest");
        };
        assert_eq!(usize::from(req.license_header.preamble_message_size), patched.len() - 4);
        let der = req.get_public_key().unwrap().expect("certificate injected");
        let key = pkcs1::RsaPublicKey::from_der(&der).unwrap();
        assert_eq!(key.modulus.as_bytes(), n_be.as_slice());
        assert_eq!(key.public_exponent.as_bytes(), &[0x01, 0x00, 0x01]);
    }

    #[test]
    fn rsa_raw_little_endian() {
        // n = 61 * 53 = 3233, e = 17: 65^17 mod 3233 = 2790
        let key = RsaPublicKey {
            n: BigUint::from(3233u32),
            e: BigUint::from(17u32),
        };
        let out = key.encrypt_le(&[65]);
        assert_eq!(out, 2790u16.to_le_bytes().to_vec());
    }
}
