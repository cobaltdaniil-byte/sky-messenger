use crate::storage::SkyMlsSqliteProvider;
use jni::{
    objects::{JByteArray, JClass, JObject, JString},
    sys::{jboolean, jbyteArray, jstring},
    JNIEnv,
};
use openmls_traits::{crypto::OpenMlsCrypto, OpenMlsProvider};
use std::{
    panic::{catch_unwind, AssertUnwindSafe},
    path::Path,
};
use zeroize::Zeroize;

const STORAGE_KEY_BYTES: usize = 32;

/// Opens only an existing SQLCipher store. The provider may run its pinned
/// OpenMLS storage migrations; it never creates or initializes a database.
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


/// Creates a new encrypted store only when the target path does not exist.
/// Existing files are never opened, truncated, migrated, or removed here.
fn initialize_new_store(path: &str, key_bytes: &mut [u8]) -> Result<String, String> {
    if path.is_empty() || path.len() > 4096 || !Path::new(path).is_absolute() {
        return Err("native_mls_database_path_invalid".into());
    }
    if key_bytes.len() != STORAGE_KEY_BYTES {
        return Err("native_mls_storage_key_length_invalid".into());
    }
    let mut key = [0u8; STORAGE_KEY_BYTES];
    key.copy_from_slice(key_bytes);
    let result = (|| {
        let provider = SkyMlsSqliteProvider::initialize_new_database(path, &key)?;
        provider.crypto().supports(crate::sky_ciphersuite())
            .map_err(|_| "native_mls_ciphersuite_unavailable".to_owned())?;
        drop(provider);
        Ok(r#"{"ok":true,"created":true,"ciphersuite":1,"storage":"sqlcipher"}"#.to_owned())
    })();
    key.zeroize();
    result
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_initializeNewStore(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
) -> jstring {
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => {
            return env.new_string(error_response("native_mls_database_path_invalid"))
                .map(|value| value.into_raw()).unwrap_or(std::ptr::null_mut());
        }
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => {
            return env.new_string(error_response("native_mls_storage_key_invalid"))
                .map(|value| value.into_raw()).unwrap_or(std::ptr::null_mut());
        }
    };
    let result = catch_unwind(AssertUnwindSafe(|| initialize_new_store(&path, &mut key_bytes)));
    key_bytes.zeroize();
    let response = match result {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => error_response(&error),
        Err(_) => error_response("native_mls_internal_error"),
    };
    env.new_string(response).map(|value| value.into_raw()).unwrap_or(std::ptr::null_mut())
}

/// Load the persisted Ed25519 OpenMLS signer, creating it only when the
/// Kotlin account/device store explicitly authorizes first-time creation.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_ensureSigningIdentity(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    allow_create: jboolean,
) -> jstring {
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => {
            return env.new_string(error_response("native_mls_database_path_invalid"))
                .map(|value| value.into_raw()).unwrap_or(std::ptr::null_mut());
        }
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => {
            return env.new_string(error_response("native_mls_storage_key_invalid"))
                .map(|value| value.into_raw()).unwrap_or(std::ptr::null_mut());
        }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if path.is_empty() || path.len() > 4096 || !Path::new(&path).is_absolute() {
            return Err("native_mls_database_path_invalid".to_owned());
        }
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut key = [0u8; STORAGE_KEY_BYTES];
        key.copy_from_slice(&key_bytes);
        let identity = SkyMlsSqliteProvider::ensure_signing_identity(
            &path, &key, allow_create != 0,
        );
        key.zeroize();
        identity.map(|(signer, mut public_key, created)| {
            drop(signer);
            let mut encoded = String::with_capacity(public_key.len() * 2);
            for byte in &public_key {
                use std::fmt::Write as _;
                let _ = write!(&mut encoded, "{byte:02x}");
            }
            public_key.zeroize();
            format!(
                r#"{{"ok":true,"created":{},"algorithm":"Ed25519","publicKeyHex":"{}"}}"#,
                created, encoded
            )
        })
    }));
    key_bytes.zeroize();
    let response = match result {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => error_response(&error),
        Err(_) => error_response("native_mls_internal_error"),
    };
    env.new_string(response).map(|value| value.into_raw()).unwrap_or(std::ptr::null_mut())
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
    fn jni_boundary_initializes_only_absent_store_and_preserves_existing_file() {
        let path = test_path();
        let mut key = TEST_KEY;
        let created = initialize_new_store(path.to_str().unwrap(), &mut key)
            .expect("initialize new SQLCipher store");
        assert!(created.contains(r#""created":true"#));
        let original = fs::read(&path).expect("read created encrypted database");
        let mut second_key = TEST_KEY;
        assert!(initialize_new_store(path.to_str().unwrap(), &mut second_key).is_err());
        assert_eq!(fs::read(&path).expect("read preserved database"), original);
        let mut inspect_key = TEST_KEY;
        assert!(inspect_existing_store(path.to_str().unwrap(), &mut inspect_key).is_ok());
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


/// Builds a device-bound OpenMLS KeyPackage using the existing AndroidKeyStore
/// signer callback. Its HPKE private material is persisted by OpenMLS in SQLCipher.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_generateKeyPackage(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    callback: JObject<'_>,
    account_public_id: JString<'_>,
    device_id: JString<'_>,
    signing_key_fingerprint: JString<'_>,
    signing_public_key: JByteArray<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let account_public_id: String = match env.get_string(&account_public_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_account_public_id_invalid"),
    };
    let device_id: String = match env.get_string(&device_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_device_id_invalid"),
    };
    let signing_key_fingerprint: String = match env.get_string(&signing_key_fingerprint) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_registered_signing_key_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let mut public_key = match env.convert_byte_array(&signing_public_key) {
        Ok(value) => value,
        Err(_) => {
            key_bytes.zeroize();
            return fail(&mut env, "mls_registered_signing_key_invalid");
        }
    };

    let result = catch_unwind(AssertUnwindSafe(|| {
        if path.is_empty() || path.len() > 4096 || !Path::new(&path).is_absolute() {
            return Err("native_mls_database_path_invalid".to_owned());
        }
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let signer = crate::keystore_signer::AndroidKeyStoreSigner::new(&mut env, callback)?;
        let generated = crate::key_package::generate_device_key_package(
            &path,
            &storage_key,
            &signer,
            &account_public_id,
            &device_id,
            &signing_key_fingerprint,
            &public_key,
        );
        storage_key.zeroize();
        generated
    }));
    key_bytes.zeroize();
    public_key.zeroize();

    let mut encoded = match result {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(error)) => return fail(&mut env, &error),
        Err(_) => return fail(&mut env, "native_mls_internal_error"),
    };
    let output = match env.byte_array_from_slice(&encoded) {
        Ok(value) => value,
        Err(_) => {
            encoded.zeroize();
            return fail(&mut env, "native_mls_key_package_output_failed");
        }
    };
    encoded.zeroize();
    output.into_raw()
}


/// Validates an untrusted KeyPackage's OpenMLS signature and exact SKY device credential.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_validateKeyPackage(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    encoded: JByteArray<'_>,
    account_public_id: JString<'_>,
    device_id: JString<'_>,
    signing_key_fingerprint: JString<'_>,
    signing_public_key: JByteArray<'_>,
) -> jboolean {
    let mut payload = match env.convert_byte_array(&encoded) {
        Ok(value) => value,
        Err(_) => return 0,
    };
    let account_public_id: String = match env.get_string(&account_public_id) {
        Ok(value) => value.into(),
        Err(_) => { payload.zeroize(); return 0; }
    };
    let device_id: String = match env.get_string(&device_id) {
        Ok(value) => value.into(),
        Err(_) => { payload.zeroize(); return 0; }
    };
    let signing_key_fingerprint: String = match env.get_string(&signing_key_fingerprint) {
        Ok(value) => value.into(),
        Err(_) => { payload.zeroize(); return 0; }
    };
    let mut public_key = match env.convert_byte_array(&signing_public_key) {
        Ok(value) => value,
        Err(_) => { payload.zeroize(); return 0; }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        crate::key_package::validate_device_key_package(
            &payload,
            &account_public_id,
            &device_id,
            &signing_key_fingerprint,
            &public_key,
        )
    }));
    payload.zeroize();
    public_key.zeroize();
    match result {
        Ok(Ok(())) => 1,
        _ => 0,
    }
}
