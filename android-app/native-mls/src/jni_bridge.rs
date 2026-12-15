use crate::storage::SkyMlsSqliteProvider;
use jni::{
    objects::{JByteArray, JClass, JString},
    sys::jstring,
    JNIEnv,
};
use openmls_traits::OpenMlsProvider;
use std::{
    panic::{catch_unwind, AssertUnwindSafe},
    path::Path,
};
use zeroize::Zeroize;

const STORAGE_KEY_BYTES: usize = 32;

/// Opens an existing SQLCipher store in read-only-by-contract mode (the
/// provider itself opens READ_WRITE because OpenMLS migrations may be needed).
/// This entry point never creates a database and never initializes a new store.
fn inspect_existing_store(path: &str, key_bytes: &mut [u8]) -> Result<String, String> {
    if path.is_empty() || path.len() > 4096 || !Path::new(path).is_absolute() {
        return Err("native_mls_database_path_invalid".into());
    }
    if key_bytes.len() != STORAGE_KEY_BYTES {
        return Err("native_mls_storage_key_length_invalid".into());
    }

    let mut key = [0u8; STORAGE_KEY_BYTES];
    key.copy_from_slice(key_bytes);
    let result = (|| {
        let provider = SkyMlsSqliteProvider::open_existing_database(path, &key)?;
        provider
            .crypto()
            .supports(crate::sky_ciphersuite())
            .map_err(|_| "native_mls_ciphersuite_unavailable".to_owned())?;
        drop(provider);
        Ok(r#"{"ok":true,"ciphersuite":1,"storage":"sqlcipher"}"#.to_owned())
    })();
    key.zeroize();
    result
}

fn error_response(error: &str) -> String {
    // All errors passed here are fixed internal identifiers, never user input.
    format!(r#"{{"ok":false,"error":"{error}"}}"#)
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_inspectExistingStore(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
) -> jstring {
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => {
            return env
                .new_string(error_response("native_mls_database_path_invalid"))
                .map(|value| value.into_raw())
                .unwrap_or(std::ptr::null_mut());
        }
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => {
            return env
                .new_string(error_response("native_mls_storage_key_invalid"))
                .map(|value| value.into_raw())
                .unwrap_or(std::ptr::null_mut());
        }
    };

    let result = catch_unwind(AssertUnwindSafe(|| inspect_existing_store(&path, &mut key_bytes)));
    key_bytes.zeroize();

    let response = match result {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => error_response(&error),
        Err(_) => error_response("native_mls_internal_error"),
    };

    env.new_string(response)
        .map(|value| value.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };

    static NEXT_TEST_DB: AtomicU64 = AtomicU64::new(0);
    const TEST_KEY: [u8; STORAGE_KEY_BYTES] = [0x73; STORAGE_KEY_BYTES];

    fn test_path() -> PathBuf {
        let id = NEXT_TEST_DB.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("sky-native-jni-{id}.db"))
    }

    #[test]
    fn jni_boundary_inspects_existing_encrypted_store_without_creating_it() {
        let path = test_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize isolated test database");
        drop(provider);

        let mut key = TEST_KEY;
        let result = inspect_existing_store(path.to_str().unwrap(), &mut key)
            .expect("inspect existing SQLCipher database");
        assert!(result.contains(r#""ok":true"#));
        assert!(result.contains(r#""ciphersuite":1"#));
        assert!(key.iter().all(|byte| *byte == 0x73));

        let missing = path.with_extension("missing.db");
        let mut key = TEST_KEY;
        assert!(inspect_existing_store(missing.to_str().unwrap(), &mut key).is_err());
        assert!(!missing.exists());

        let mut wrong_key = [0x19; STORAGE_KEY_BYTES];
        assert!(inspect_existing_store(path.to_str().unwrap(), &mut wrong_key).is_err());

        fs::remove_file(path).expect("remove only isolated test database");
    }

    #[test]
    fn jni_boundary_rejects_invalid_key_length_and_relative_paths() {
        let mut short_key = [0u8; 31];
        assert_eq!(
            inspect_existing_store("/tmp/unused.db", &mut short_key).unwrap_err(),
            "native_mls_storage_key_length_invalid"
        );
        let mut key = TEST_KEY;
        assert_eq!(
            inspect_existing_store("relative.db", &mut key).unwrap_err(),
            "native_mls_database_path_invalid"
        );
    }
}
