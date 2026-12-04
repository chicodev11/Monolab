use crate::app::data_root::MonolabDirs;
use std::path::PathBuf;

use ed25519_dalek::SigningKey;
use tauri::{AppHandle, Manager};

const KEY_FILE: &str = "relay-device.key";

fn key_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().monolab_data_dir().map_err(|error| error.to_string())?.join(KEY_FILE))
}

fn existing_key(app: &AppHandle) -> Option<SigningKey> {
    let sealed = std::fs::read(key_path(app).ok()?).ok()?;
    let seed: [u8; 32] = unseal(&sealed)?.try_into().ok()?;
    Some(SigningKey::from_bytes(&seed))
}

pub(crate) fn device_key(app: &AppHandle) -> Result<SigningKey, String> {
    if let Some(key) = existing_key(app) {
        return Ok(key);
    }
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).map_err(|error| format!("Could not make a device key: {error}"))?;
    let sealed = seal(&seed).ok_or("Windows couldn't protect the device key.")?;
    let path = key_path(app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, &sealed)
        .and_then(|()| std::fs::rename(&temp, &path))
        .map_err(|error| format!("Could not save the device key: {error}"))?;
    Ok(SigningKey::from_bytes(&seed))
}

#[cfg(windows)]
fn dpapi(data: &[u8], protect: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    unsafe {
        let ok = if protect {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 || output.pbData.is_null() {
            return None;
        }
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData as _);
        Some(bytes)
    }
}

#[cfg(windows)]
pub(crate) fn seal(seed: &[u8]) -> Option<Vec<u8>> {
    dpapi(seed, true)
}

#[cfg(windows)]
pub(crate) fn unseal(sealed: &[u8]) -> Option<Vec<u8>> {
    dpapi(sealed, false)
}

#[cfg(not(windows))]
pub(crate) fn seal(seed: &[u8]) -> Option<Vec<u8>> {
    Some(seed.to_vec())
}

#[cfg(not(windows))]
pub(crate) fn unseal(sealed: &[u8]) -> Option<Vec<u8>> {
    Some(sealed.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_keys_open_again() {
        let seed = [7u8; 32];
        let sealed = seal(&seed).unwrap();
        #[cfg(windows)]
        assert_ne!(sealed, seed.to_vec(), "DPAPI wraps the key");
        assert_eq!(unseal(&sealed).unwrap(), seed.to_vec());
        #[cfg(windows)]
        assert!(unseal(b"not sealed").is_none());
    }
}
