use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use rand::RngCore;
use zeroize::Zeroizing;

/// Portable built-in 256-bit AES-GCM key so passwords in `rdp-config.json` remain encrypted at rest
/// (never stored in cleartext), while allowing zero-prompt instant startup across any machine.
const PORTABLE_VAULT_KEY: [u8; 32] = [
    0x52, 0x44, 0x50, 0x5F, 0x4D, 0x41, 0x4E, 0x41,
    0x47, 0x45, 0x52, 0x5F, 0x50, 0x4F, 0x52, 0x54,
    0x41, 0x42, 0x4C, 0x45, 0x5F, 0x41, 0x45, 0x53,
    0x32, 0x35, 0x36, 0x5F, 0x4B, 0x45, 0x59, 0x31,
];

#[derive(Default)]
pub struct VaultMemoryState;

impl VaultMemoryState {
    pub fn new() -> Self {
        Self
    }

    /// Encrypts a plaintext credential password using AES-256-GCM.
    /// Format: `base64(nonce_12_bytes):base64(ciphertext_with_auth_tag)`
    pub fn encrypt_secret(&self, plaintext: &str) -> Result<String> {
        Self::encrypt_with_key(&PORTABLE_VAULT_KEY, plaintext.as_bytes())
    }

    /// Decrypts a stored `nonce:ciphertext` password using AES-256-GCM.
    pub fn decrypt_secret(&self, encrypted_payload: &str) -> Result<Zeroizing<String>> {
        if encrypted_payload.is_empty() {
            return Ok(Zeroizing::new(String::new()));
        }

        let bytes = Self::decrypt_with_key(&PORTABLE_VAULT_KEY, encrypted_payload)?;
        let text =
            String::from_utf8(bytes).map_err(|e| anyhow!("Decrypted UTF-8 error: {e}"))?;
        Ok(Zeroizing::new(text))
    }

    fn encrypt_with_key(key: &[u8; 32], plaintext: &[u8]) -> Result<String> {
        let cipher = Aes256Gcm::new_from_slice(key)
            .map_err(|e| anyhow!("Failed to initialize AES-256-GCM: {e}"))?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);

        let ciphertext = cipher
            .encrypt(nonce, plaintext)
            .map_err(|e| anyhow!("AES-256-GCM encryption failed: {e}"))?;

        Ok(format!(
            "{}:{}",
            BASE64.encode(nonce_bytes),
            BASE64.encode(ciphertext)
        ))
    }

    fn decrypt_with_key(key: &[u8; 32], payload: &str) -> Result<Vec<u8>> {
        let (nonce_b64, cipher_b64) = payload
            .split_once(':')
            .ok_or_else(|| anyhow!("Invalid encrypted payload format (expected nonce:ciphertext)"))?;

        let nonce_bytes = BASE64
            .decode(nonce_b64)
            .map_err(|e| anyhow!("Invalid nonce base64: {e}"))?;
        if nonce_bytes.len() != 12 {
            return Err(anyhow!("Invalid AES-GCM nonce length"));
        }

        let ciphertext = BASE64
            .decode(cipher_b64)
            .map_err(|e| anyhow!("Invalid ciphertext base64: {e}"))?;

        let cipher = Aes256Gcm::new_from_slice(key)
            .map_err(|e| anyhow!("Failed to initialize AES-256-GCM: {e}"))?;
        let nonce = Nonce::from_slice(&nonce_bytes);

        let plaintext = cipher
            .decrypt(nonce, ciphertext.as_ref())
            .map_err(|_| anyhow!("憑證密碼解密失敗（請於憑證庫重新儲存此憑證的密碼）"))?;

        Ok(plaintext)
    }
}
