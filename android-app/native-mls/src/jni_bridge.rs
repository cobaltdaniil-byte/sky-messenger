use crate::storage::SkyMlsSqliteProvider;
use jni::{
    objects::{JByteArray, JClass, JObject, JString},
    sys::{jboolean, jbyteArray, jlong, jstring},
    JNIEnv,
};
use openmls_traits::{crypto::OpenMlsCrypto, OpenMlsProvider};
use std::{
    panic::{catch_unwind, AssertUnwindSafe},
    path::Path,
};
use zeroize::{Zeroize, Zeroizing};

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

fn pack_group_bootstrap(
    mut group_id: Vec<u8>,
    mut commit: Vec<u8>,
    mut welcome: Vec<u8>,
) -> Result<Vec<u8>, String> {
    if group_id.is_empty() || commit.is_empty() || welcome.is_empty() ||
        group_id.len() > 256 || commit.len() > 256 * 1024 || welcome.len() > 256 * 1024 {
        group_id.zeroize();
        commit.zeroize();
        welcome.zeroize();
        return Err("mls_group_bootstrap_payload_invalid".to_owned());
    }
    let mut output = Vec::with_capacity(19 + group_id.len() + commit.len() + welcome.len());
    output.extend_from_slice(b"SKYMLS1");
    for length in [group_id.len(), commit.len(), welcome.len()] {
        output.extend_from_slice(&(length as u32).to_be_bytes());
    }
    output.append(&mut group_id);
    output.append(&mut commit);
    output.append(&mut welcome);
    Ok(output)
}

/// Creates a group and adds one remote member. Returns a length-prefixed
/// SKYMLS1 frame: group ID, Commit, and recipient-only Welcome.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_createGroupAndAddMember(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    callback: JObject<'_>,
    account_public_id: JString<'_>,
    device_id: JString<'_>,
    signing_key_fingerprint: JString<'_>,
    signing_public_key: JByteArray<'_>,
    recipient_account_public_id: JString<'_>,
    recipient_device_id: JString<'_>,
    recipient_signing_key_fingerprint: JString<'_>,
    recipient_signing_public_key: JByteArray<'_>,
    recipient_key_package: JByteArray<'_>,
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
    let recipient_account_public_id: String = match env.get_string(&recipient_account_public_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_recipient_account_public_id_invalid"),
    };
    let recipient_device_id: String = match env.get_string(&recipient_device_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_recipient_device_id_invalid"),
    };
    let recipient_signing_key_fingerprint: String = match env.get_string(&recipient_signing_key_fingerprint) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_recipient_signing_key_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let mut signing_public = match env.convert_byte_array(&signing_public_key) {
        Ok(value) => value,
        Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_registered_signing_key_invalid"); }
    };
    let mut recipient_public = match env.convert_byte_array(&recipient_signing_public_key) {
        Ok(value) => value,
        Err(_) => {
            key_bytes.zeroize();
            signing_public.zeroize();
            return fail(&mut env, "mls_recipient_signing_key_invalid");
        }
    };
    let mut package = match env.convert_byte_array(&recipient_key_package) {
        Ok(value) => value,
        Err(_) => {
            key_bytes.zeroize();
            signing_public.zeroize();
            recipient_public.zeroize();
            return fail(&mut env, "mls_key_package_invalid");
        }
    };

    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let signer = crate::keystore_signer::AndroidKeyStoreSigner::new(&mut env, callback)?;
        let result = crate::group::create_group_and_add_member(
            &path,
            &storage_key,
            &signer,
            &account_public_id,
            &device_id,
            &signing_key_fingerprint,
            &signing_public,
            &recipient_account_public_id,
            &recipient_device_id,
            &recipient_signing_key_fingerprint,
            &recipient_public,
            &package,
        ).and_then(|(group_id, commit, welcome)| pack_group_bootstrap(group_id, commit, welcome));
        storage_key.zeroize();
        result
    }));
    key_bytes.zeroize();
    signing_public.zeroize();
    recipient_public.zeroize();
    package.zeroize();

    let mut encoded = match result {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(error)) => return fail(&mut env, &error),
        Err(_) => return fail(&mut env, "native_mls_internal_error"),
    };
    let output = match env.byte_array_from_slice(&encoded) {
        Ok(value) => value,
        Err(_) => {
            encoded.zeroize();
            return fail(&mut env, "mls_group_bootstrap_output_failed");
        }
    };
    encoded.zeroize();
    output.into_raw()
}

/// Joins a group from an authenticated recipient-only Welcome and returns its serialized GroupId.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_joinGroupFromWelcome(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    welcome: JByteArray<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let mut welcome_bytes = match env.convert_byte_array(&welcome) {
        Ok(value) => value,
        Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_welcome_invalid"); }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let joined = crate::group::join_group_from_welcome(&path, &storage_key, &welcome_bytes);
        storage_key.zeroize();
        joined
    }));
    key_bytes.zeroize();
    welcome_bytes.zeroize();
    let mut encoded = match result {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(error)) => return fail(&mut env, &error),
        Err(_) => return fail(&mut env, "native_mls_internal_error"),
    };
    let output = match env.byte_array_from_slice(&encoded) {
        Ok(value) => value,
        Err(_) => { encoded.zeroize(); return fail(&mut env, "mls_group_id_output_failed"); }
    };
    encoded.zeroize();
    output.into_raw()
}


/// Join a Welcome and atomically stage its conversation mapping and pending ACK.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_joinGroupFromWelcomeAndStageAck(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    conversation_id: JString<'_>, delivery_id: JString<'_>, message_digest: JString<'_>,
    welcome: JByteArray<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let delivery_id: String = match env.get_string(&delivery_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_delivery_id_invalid"),
    };
    let message_digest: String = match env.get_string(&message_digest) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_message_digest_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let mut welcome_bytes = match env.convert_byte_array(&welcome) {
        Ok(v) => v, Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_welcome_invalid"); },
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let joined = crate::group::join_group_from_welcome_and_stage_ack(
            &path, &storage_key, &conversation_id, &delivery_id, &message_digest, &welcome_bytes,
        );
        storage_key.zeroize();
        joined
    }));
    key_bytes.zeroize();
    welcome_bytes.zeroize();
    let mut encoded = match result {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(error)) => return fail(&mut env, &error),
        Err(_) => return fail(&mut env, "native_mls_internal_error"),
    };
    let output = match env.byte_array_from_slice(&encoded) {
        Ok(v) => v,
        Err(_) => { encoded.zeroize(); return fail(&mut env, "mls_group_id_output_failed"); },
    };
    encoded.zeroize();
    output.into_raw()
}

/// Encrypts one application message using the account/device-scoped MLS group./// Encrypts one application message using the account/device-scoped MLS group.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_encryptApplicationMessage(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    callback: JObject<'_>,
    group_id: JByteArray<'_>,
    plaintext: JByteArray<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let group_id_bytes = match env.convert_byte_array(&group_id) {
        Ok(value) => value,
        Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_group_id_invalid"); }
    };
    let mut plaintext_bytes = match env.convert_byte_array(&plaintext) {
        Ok(value) => value,
        Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_application_plaintext_invalid"); }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let signer = crate::keystore_signer::AndroidKeyStoreSigner::new(&mut env, callback)?;
        let encrypted = crate::group::encrypt_application_message(
            &path, &storage_key, &group_id_bytes, &signer, &plaintext_bytes,
        );
        storage_key.zeroize();
        encrypted
    }));
    key_bytes.zeroize();
    plaintext_bytes.zeroize();
    match result {
        Ok(Ok(mut encoded)) => {
            let output = match env.byte_array_from_slice(&encoded) {
                Ok(value) => value,
                Err(_) => { encoded.zeroize(); return fail(&mut env, "mls_application_ciphertext_output_failed"); }
            };
            encoded.zeroize();
            output.into_raw()
        }
        Ok(Err(error)) => fail(&mut env, &error),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}


/// Encrypt and durably stage an outgoing message with the same ratchet transaction.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_encryptApplicationMessageAndStageOutbox(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    callback: JObject<'_>, conversation_id: JString<'_>, client_message_id: JString<'_>,
    sender_public_id: JString<'_>, created_at: jlong, group_id: JByteArray<'_>,
    plaintext: JByteArray<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let client_message_id: String = match env.get_string(&client_message_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_client_message_id_invalid"),
    };
    let sender_public_id: String = match env.get_string(&sender_public_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_sender_public_id_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let mut group_id_bytes = match env.convert_byte_array(&group_id) {
        Ok(v) => v,
        Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_group_id_invalid"); },
    };
    let mut plaintext_bytes = match env.convert_byte_array(&plaintext) {
        Ok(v) => v,
        Err(_) => {
            key_bytes.zeroize();
            group_id_bytes.zeroize();
            return fail(&mut env, "mls_application_plaintext_invalid");
        },
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = Zeroizing::new([0u8; STORAGE_KEY_BYTES]);
        storage_key.copy_from_slice(&key_bytes);
        let signer = crate::keystore_signer::AndroidKeyStoreSigner::new(&mut env, callback)?;
        crate::group::encrypt_application_message_and_stage_outbox(
            &path, &storage_key, &conversation_id, &client_message_id,
            &sender_public_id, created_at as i64, &group_id_bytes, &signer, &plaintext_bytes,
        )
    }));
    key_bytes.zeroize();
    group_id_bytes.zeroize();
    plaintext_bytes.zeroize();
    match result {
        Ok(Ok(mut encoded)) => {
            let output = match env.byte_array_from_slice(&encoded) {
                Ok(v) => v,
                Err(_) => {
                    encoded.zeroize();
                    return fail(&mut env, "mls_outgoing_ciphertext_output_failed");
                }
            };
            encoded.zeroize();
            output.into_raw()
        }
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

/// Authenticates and decrypts one application message; caller must erase returned plaintext.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_decryptApplicationMessage(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    group_id: JByteArray<'_>,
    ciphertext: JByteArray<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let group_id_bytes = match env.convert_byte_array(&group_id) {
        Ok(value) => value,
        Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_group_id_invalid"); }
    };
    let mut ciphertext_bytes = match env.convert_byte_array(&ciphertext) {
        Ok(value) => value,
        Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_application_ciphertext_invalid"); }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let decrypted = crate::group::decrypt_application_message(
            &path, &storage_key, &group_id_bytes, &ciphertext_bytes,
        );
        storage_key.zeroize();
        decrypted
    }));
    key_bytes.zeroize();
    ciphertext_bytes.zeroize();
    match result {
        Ok(Ok(mut plaintext)) => {
            let output = match env.byte_array_from_slice(&plaintext) {
                Ok(value) => value,
                Err(_) => { plaintext.zeroize(); return fail(&mut env, "mls_application_plaintext_output_failed"); }
            };
            plaintext.zeroize();
            output.into_raw()
        }
        Ok(Err(error)) => fail(&mut env, &error),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}




fn append_u16_bytes(frame: &mut Vec<u8>, value: &[u8]) -> Result<(), String> {
    let len = u16::try_from(value.len()).map_err(|_| "mls_pending_frame_field_too_large".to_owned())?;
    frame.extend_from_slice(&len.to_be_bytes());
    frame.extend_from_slice(value);
    Ok(())
}

fn append_u32_bytes(frame: &mut Vec<u8>, value: &[u8]) -> Result<(), String> {
    let len = u32::try_from(value.len()).map_err(|_| "mls_pending_frame_field_too_large".to_owned())?;
    frame.extend_from_slice(&len.to_be_bytes());
    frame.extend_from_slice(value);
    Ok(())
}


fn encode_pending_mls_outgoing_frame(
    mut items: Vec<crate::storage::SkyPendingMlsOutgoingMessage>,
) -> Result<Vec<u8>, String> {
    if items.len() > 50 {
        return Err("mls_outgoing_outbox_limit_invalid".to_owned());
    }
    let mut frame = Vec::new();
    frame.extend_from_slice(b"SKYO1");
    frame.extend_from_slice(&(items.len() as u32).to_be_bytes());
    for item in items.iter_mut() {
        if item.ciphertext.is_empty() || item.ciphertext.len() > 256 * 1024 {
            return Err("mls_outgoing_outbox_record_invalid".to_owned());
        }
        // Expose only the retry identity and opaque ciphertext to Kotlin.
        // Plaintext stays inside SQLCipher and is loaded only during promotion.
        append_u32_bytes(&mut frame, item.client_message_id.as_bytes())?;
        append_u32_bytes(&mut frame, &item.ciphertext)?;
        item.group_id.zeroize();
        item.ciphertext.zeroize();
        item.plaintext.zeroize();
    }
    Ok(frame)
}

/// Load the oldest pending outgoing ciphertexts from SQLCipher.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_loadPendingMlsOutgoingMessages(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    conversation_id: JString<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let pending = crate::storage::load_pending_mls_outgoing(
            &path, &storage_key, &conversation_id, 50,
        );
        storage_key.zeroize();
        encode_pending_mls_outgoing_frame(pending?)
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(mut frame)) => {
            let output = match env.byte_array_from_slice(&frame) {
                Ok(v) => v,
                Err(_) => {
                    frame.zeroize();
                    return fail(&mut env, "mls_outgoing_outbox_frame_output_failed");
                }
            };
            frame.zeroize();
            output.into_raw()
        }
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

/// Complete an outgoing row only after the existing VDS transport accepts it.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_completePendingMlsOutgoingMessage(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    conversation_id: JString<'_>, client_message_id: JString<'_>,
) -> jboolean {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        0
    };
    let path: String = match env.get_string(&path) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let client_message_id: String = match env.get_string(&client_message_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_client_message_id_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let completed = crate::storage::complete_pending_mls_outgoing(
            &path, &storage_key, &conversation_id, &client_message_id,
        );
        storage_key.zeroize();
        completed
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(())) => 1,
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

fn encode_pending_validation_frame(
    mut item: crate::storage::SkyPendingMlsValidation,
) -> Result<Vec<u8>, String> {
    if item.signature_public_key.len() != 32 ||
        item.credential_identity.is_empty() || item.credential_identity.len() > 6 * 1024 ||
        item.plaintext.is_empty() || item.plaintext.len() > 64 * 1024 ||
        !(0..=2).contains(&item.state) {
        return Err("mls_pending_validation_record_invalid".to_owned());
    }
    let failure = item.failure_code.as_deref().unwrap_or("").as_bytes();
    if failure.len() > 64 {
        return Err("mls_pending_validation_failure_code_invalid".to_owned());
    }
    let mut frame = Vec::with_capacity(
        5 + 2 + 36 + 2 + 36 + 2 + 43 + 8 + 1 + 2 + failure.len() +
            4 + item.credential_identity.len() + 32 + 4 + item.plaintext.len(),
    );
    frame.extend_from_slice(b"SKYP1");
    append_u16_bytes(&mut frame, item.delivery_id.as_bytes())?;
    append_u16_bytes(&mut frame, item.client_message_id.as_bytes())?;
    append_u16_bytes(&mut frame, item.message_digest.as_bytes())?;
    frame.extend_from_slice(&item.created_at.to_be_bytes());
    frame.push(item.state as u8);
    append_u16_bytes(&mut frame, failure)?;
    append_u32_bytes(&mut frame, &item.credential_identity)?;
    frame.extend_from_slice(&item.signature_public_key);
    append_u32_bytes(&mut frame, &item.plaintext)?;
    item.credential_identity.zeroize();
    item.signature_public_key.zeroize();
    item.plaintext.zeroize();
    Ok(frame)
}

/// Returns one bounded pending-delivery frame, or an empty byte array when absent.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_loadPendingMlsValidation(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    conversation_id: JString<'_>,
    delivery_id: JString<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let delivery_id: String = match env.get_string(&delivery_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_delivery_id_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let pending = crate::storage::find_pending_mls_validation(
            &path, &storage_key, &conversation_id, &delivery_id,
        );
        storage_key.zeroize();
        match pending? {
            Some(item) => encode_pending_validation_frame(item),
            None => Ok(Vec::new()),
        }
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(mut frame)) => {
            let output = match env.byte_array_from_slice(&frame) {
                Ok(value) => value,
                Err(_) => {
                    frame.zeroize();
                    return fail(&mut env, "mls_pending_validation_frame_output_failed");
                }
            };
            frame.zeroize();
            output.into_raw()
        }
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

fn encode_pending_validation_ack_ids(ids: Vec<String>) -> Result<Vec<u8>, String> {
    if ids.len() > 50 { return Err("mls_pending_validation_ack_limit_invalid".to_owned()); }
    let mut frame = Vec::with_capacity(8 + ids.len() * 38);
    frame.extend_from_slice(b"SKYAQ1");
    frame.extend_from_slice(&(ids.len() as u16).to_be_bytes());
    for id in ids {
        if !crate::key_package::valid_uuid(&id) {
            return Err("mls_pending_validation_ack_id_invalid".to_owned());
        }
        append_u16_bytes(&mut frame, id.as_bytes())?;
    }
    Ok(frame)
}


/// Return the digest bound to one exact pending Welcome ACK ID.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_loadPendingMlsWelcomeAckDigest(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    conversation_id: JString<'_>, delivery_id: JString<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let delivery_id: String = match env.get_string(&delivery_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_delivery_id_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let digest = crate::storage::load_pending_mls_welcome_ack_digest(
            &path, &storage_key, &conversation_id, &delivery_id,
        );
        storage_key.zeroize();
        digest
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(mut digest)) => {
            let output = match env.byte_array_from_slice(&digest) {
                Ok(v) => v,
                Err(_) => { digest.zeroize(); return fail(&mut env, "mls_welcome_digest_output_failed"); },
            };
            digest.zeroize();
            output.into_raw()
        }
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

/// Returns locally validated delivery IDs still awaiting server ACK cleanup./// Returns locally validated delivery IDs still awaiting server ACK cleanup.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_loadPendingMlsValidationAckIds(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    conversation_id: JString<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid") };
    let conversation_id: String = match env.get_string(&conversation_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid") };
    let mut key_bytes = match env.convert_byte_array(&key) { Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid") };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES { return Err("native_mls_storage_key_length_invalid".to_owned()); }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let ids = crate::storage::list_pending_mls_validation_ack_ids(
            &path, &storage_key, &conversation_id, 50,
        );
        storage_key.zeroize();
        encode_pending_validation_ack_ids(ids?)
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(mut frame)) => {
            let output = match env.byte_array_from_slice(&frame) {
                Ok(v) => v,
                Err(_) => { frame.zeroize(); return fail(&mut env, "mls_pending_validation_ack_frame_output_failed"); }
            };
            frame.zeroize();
            output.into_raw()
        }
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}


/// Return pending Welcome ACK IDs using the strict SKYAQ1 UUID frame.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_loadPendingMlsWelcomeAckIds(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    conversation_id: JString<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let ids = crate::storage::list_pending_mls_welcome_ack_ids(
            &path, &storage_key, &conversation_id, 50,
        );
        storage_key.zeroize();
        encode_pending_validation_ack_ids(ids?)
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(mut frame)) => {
            let output = match env.byte_array_from_slice(&frame) {
                Ok(v) => v,
                Err(_) => { frame.zeroize(); return fail(&mut env, "mls_welcome_ack_frame_output_failed"); },
            };
            frame.zeroize();
            output.into_raw()
        }
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_markPendingMlsValidationValidated(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    conversation_id: JString<'_>,
    delivery_id: JString<'_>,
    message_digest: JString<'_>,
    sender_public_id: JString<'_>,
) -> jboolean {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        0
    };
    let path: String = match env.get_string(&path) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid") };
    let conversation_id: String = match env.get_string(&conversation_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid") };
    let delivery_id: String = match env.get_string(&delivery_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_delivery_id_invalid") };
    let message_digest: String = match env.get_string(&message_digest) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_message_digest_invalid") };
    let sender_public_id: String = match env.get_string(&sender_public_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_sender_public_id_invalid") };
    let mut key_bytes = match env.convert_byte_array(&key) { Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid") };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES { return Err("native_mls_storage_key_length_invalid".to_owned()); }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let saved = crate::storage::mark_pending_mls_validation_validated(
            &path, &storage_key, &conversation_id, &delivery_id, &message_digest, &sender_public_id,
        );
        storage_key.zeroize();
        saved
    }));
    key_bytes.zeroize();
    match result { Ok(Ok(())) => 1, Ok(Err(code)) => fail(&mut env, &code), Err(_) => fail(&mut env, "native_mls_internal_error") }
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_rejectPendingMlsValidation(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    conversation_id: JString<'_>,
    delivery_id: JString<'_>,
    message_digest: JString<'_>,
    failure_code: JString<'_>,
) -> jboolean {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        0
    };
    let path: String = match env.get_string(&path) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid") };
    let conversation_id: String = match env.get_string(&conversation_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid") };
    let delivery_id: String = match env.get_string(&delivery_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_delivery_id_invalid") };
    let message_digest: String = match env.get_string(&message_digest) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_message_digest_invalid") };
    let failure_code: String = match env.get_string(&failure_code) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_validation_failure_code_invalid") };
    let mut key_bytes = match env.convert_byte_array(&key) { Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid") };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES { return Err("native_mls_storage_key_length_invalid".to_owned()); }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let saved = crate::storage::reject_pending_mls_validation(
            &path, &storage_key, &conversation_id, &delivery_id, &message_digest, &failure_code,
        );
        storage_key.zeroize();
        saved
    }));
    key_bytes.zeroize();
    match result { Ok(Ok(())) => 1, Ok(Err(code)) => fail(&mut env, &code), Err(_) => fail(&mut env, "native_mls_internal_error") }
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_deletePendingMlsValidationAfterAck(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    conversation_id: JString<'_>,
    delivery_id: JString<'_>,
) -> jboolean {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        0
    };
    let path: String = match env.get_string(&path) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid") };
    let conversation_id: String = match env.get_string(&conversation_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid") };
    let delivery_id: String = match env.get_string(&delivery_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_delivery_id_invalid") };
    let mut key_bytes = match env.convert_byte_array(&key) { Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid") };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES { return Err("native_mls_storage_key_length_invalid".to_owned()); }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let saved = crate::storage::delete_pending_mls_validation_after_ack(
            &path, &storage_key, &conversation_id, &delivery_id,
        );
        storage_key.zeroize();
        saved
    }));
    key_bytes.zeroize();
    match result { Ok(Ok(())) => 1, Ok(Err(code)) => fail(&mut env, &code), Err(_) => fail(&mut env, "native_mls_internal_error") }
}


#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_markPendingMlsWelcomeAckAcknowledged(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    conversation_id: JString<'_>, delivery_id: JString<'_>, message_digest: JString<'_>,
) -> jboolean {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        0
    };
    let path: String = match env.get_string(&path) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let delivery_id: String = match env.get_string(&delivery_id) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_delivery_id_invalid"),
    };
    let message_digest: String = match env.get_string(&message_digest) {
        Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_message_digest_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let saved = crate::storage::mark_pending_mls_welcome_acknowledged(
            &path, &storage_key, &conversation_id, &delivery_id, &message_digest,
        );
        storage_key.zeroize();
        saved
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(())) => 1,
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

/// Process an incoming application message and durably stage its credential validation row.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_processApplicationMessageIntoPendingValidation(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    group_id: JByteArray<'_>,
    conversation_id: JString<'_>,
    delivery_id: JString<'_>,
    client_message_id: JString<'_>,
    message_digest: JString<'_>,
    created_at: jlong,
    ciphertext: JByteArray<'_>,
) -> jboolean {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        0
    };
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let conversation_id: String = match env.get_string(&conversation_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_conversation_id_invalid"),
    };
    let delivery_id: String = match env.get_string(&delivery_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_delivery_id_invalid"),
    };
    let client_message_id: String = match env.get_string(&client_message_id) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_client_message_id_invalid"),
    };
    let message_digest: String = match env.get_string(&message_digest) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "mls_message_digest_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let mut group_id_bytes = match env.convert_byte_array(&group_id) {
        Ok(value) => value,
        Err(_) => {
            key_bytes.zeroize();
            return fail(&mut env, "mls_group_id_invalid");
        }
    };
    let mut ciphertext_bytes = match env.convert_byte_array(&ciphertext) {
        Ok(value) => value,
        Err(_) => {
            key_bytes.zeroize();
            group_id_bytes.zeroize();
            return fail(&mut env, "mls_application_ciphertext_invalid");
        }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES || created_at <= 0 {
            return Err("mls_pending_validation_input_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let saved = crate::group::process_application_message_into_validation_queue(
            &path,
            &storage_key,
            &group_id_bytes,
            &conversation_id,
            &delivery_id,
            &client_message_id,
            &message_digest,
            created_at,
            &ciphertext_bytes,
        );
        storage_key.zeroize();
        saved
    }));
    key_bytes.zeroize();
    group_id_bytes.zeroize();
    ciphertext_bytes.zeroize();
    match result {
        Ok(Ok(())) => 1,
        Ok(Err(code)) => fail(&mut env, &code),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

/// Decrypts an MLS application message and returns the SKYA1 sender frame.
/// Not used by the live receive path until a durable validation retry queue exists.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_decryptApplicationMessageWithSenderFrame(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    group_id: JByteArray<'_>,
    ciphertext: JByteArray<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) {
        Ok(value) => value.into(),
        Err(_) => return fail(&mut env, "native_mls_database_path_invalid"),
    };
    let mut key_bytes = match env.convert_byte_array(&key) {
        Ok(value) => value,
        Err(_) => return fail(&mut env, "native_mls_storage_key_invalid"),
    };
    let mut group_id_bytes = match env.convert_byte_array(&group_id) {
        Ok(value) => value,
        Err(_) => { key_bytes.zeroize(); return fail(&mut env, "mls_group_id_invalid"); }
    };
    let mut ciphertext_bytes = match env.convert_byte_array(&ciphertext) {
        Ok(value) => value,
        Err(_) => {
            key_bytes.zeroize();
            group_id_bytes.zeroize();
            return fail(&mut env, "mls_application_ciphertext_invalid");
        }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES {
            return Err("native_mls_storage_key_length_invalid".to_owned());
        }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let decrypted = crate::group::decrypt_application_message_with_sender_frame(
            &path, &storage_key, &group_id_bytes, &ciphertext_bytes,
        );
        storage_key.zeroize();
        decrypted
    }));
    key_bytes.zeroize();
    group_id_bytes.zeroize();
    ciphertext_bytes.zeroize();
    match result {
        Ok(Ok(mut frame)) => {
            let output = match env.byte_array_from_slice(&frame) {
                Ok(value) => value,
                Err(_) => {
                    frame.zeroize();
                    return fail(&mut env, "mls_authenticated_sender_frame_output_failed");
                }
            };
            frame.zeroize();
            output.into_raw()
        }
        Ok(Err(error)) => fail(&mut env, &error),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

/// Stores one authenticated plaintext message inside the encrypted local history.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_saveConversationMessage(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    conversation_id: JString<'_>, client_message_id: JString<'_>, sender_public_id: JString<'_>,
    created_at: jlong, plaintext: JByteArray<'_>,
) -> jboolean {
    let path: String = match env.get_string(&path) { Ok(v) => v.into(), Err(_) => return 0 };
    let conversation_id: String = match env.get_string(&conversation_id) { Ok(v) => v.into(), Err(_) => return 0 };
    let client_message_id: String = match env.get_string(&client_message_id) { Ok(v) => v.into(), Err(_) => return 0 };
    let sender_public_id: String = match env.get_string(&sender_public_id) { Ok(v) => v.into(), Err(_) => return 0 };
    let mut key_bytes = match env.convert_byte_array(&key) { Ok(v) => v, Err(_) => return 0 };
    let mut plaintext_bytes = match env.convert_byte_array(&plaintext) {
        Ok(v) => v, Err(_) => { key_bytes.zeroize(); return 0; }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES { return Err("native_mls_storage_key_length_invalid".to_owned()); }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let mut message = crate::storage::SkyStoredMessage {
            client_message_id, sender_public_id, created_at: created_at as i64,
            plaintext: std::mem::take(&mut plaintext_bytes),
        };
        let saved = crate::storage::save_conversation_message(
            &path, &storage_key, &conversation_id, &message,
        );
        message.plaintext.zeroize();
        storage_key.zeroize();
        saved
    }));
    key_bytes.zeroize();
    plaintext_bytes.zeroize();
    match result { Ok(Ok(())) => 1, _ => 0 }
}

/// Returns a bounded SKYH1 binary frame of locally stored messages.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_loadConversationMessages(
    mut env: JNIEnv<'_>, _class: JClass<'_>, path: JString<'_>, key: JByteArray<'_>,
    conversation_id: JString<'_>, limit: jlong,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid") };
    let conversation_id: String = match env.get_string(&conversation_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid") };
    let mut key_bytes = match env.convert_byte_array(&key) { Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid") };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES { return Err("native_mls_storage_key_length_invalid".to_owned()); }
        if limit <= 0 || limit > 500 { return Err("mls_history_query_invalid".to_owned()); }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let loaded = crate::storage::load_conversation_messages(
            &path, &storage_key, &conversation_id, limit as usize,
        );
        storage_key.zeroize();
        loaded.map(|mut messages| {
            let mut frame = b"SKYH1".to_vec();
            frame.extend_from_slice(&(messages.len() as u32).to_be_bytes());
            for message in &mut messages {
                for value in [message.client_message_id.as_bytes(), message.sender_public_id.as_bytes()] {
                    frame.extend_from_slice(&(value.len() as u32).to_be_bytes());
                    frame.extend_from_slice(value);
                }
                frame.extend_from_slice(&message.created_at.to_be_bytes());
                frame.extend_from_slice(&(message.plaintext.len() as u32).to_be_bytes());
                frame.extend_from_slice(&message.plaintext);
                message.plaintext.zeroize();
            }
            frame
        })
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(mut bytes)) => {
            let output = match env.byte_array_from_slice(&bytes) {
                Ok(value) => value, Err(_) => { bytes.zeroize(); return fail(&mut env, "mls_history_output_failed"); }
            };
            bytes.zeroize();
            output.into_raw()
        }
        Ok(Err(error)) => fail(&mut env, &error),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}

/// Stores a conversation-to-group binding in the existing SQLCipher database.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_saveConversationGroupMapping(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    conversation_id: JString<'_>,
    group_id: JByteArray<'_>,
) -> jboolean {
    let path: String = match env.get_string(&path) { Ok(v) => v.into(), Err(_) => return 0 };
    let conversation_id: String = match env.get_string(&conversation_id) { Ok(v) => v.into(), Err(_) => return 0 };
    let mut key_bytes = match env.convert_byte_array(&key) { Ok(v) => v, Err(_) => return 0 };
    let mut group_bytes = match env.convert_byte_array(&group_id) {
        Ok(v) => v,
        Err(_) => { key_bytes.zeroize(); return 0; }
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES { return Err("native_mls_storage_key_length_invalid".to_owned()); }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let saved = crate::storage::save_conversation_group_mapping(
            &path, &storage_key, &conversation_id, &group_bytes,
        );
        storage_key.zeroize();
        saved
    }));
    key_bytes.zeroize();
    group_bytes.zeroize();
    match result { Ok(Ok(())) => 1, _ => 0 }
}

/// Returns null when no local mapping exists; errors are thrown without exposing input data.
#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyNativeMlsNative_loadConversationGroupMapping(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    path: JString<'_>,
    key: JByteArray<'_>,
    conversation_id: JString<'_>,
) -> jbyteArray {
    let fail = |env: &mut JNIEnv<'_>, code: &str| {
        let _ = env.throw_new("java/lang/IllegalStateException", code);
        std::ptr::null_mut()
    };
    let path: String = match env.get_string(&path) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "native_mls_database_path_invalid") };
    let conversation_id: String = match env.get_string(&conversation_id) { Ok(v) => v.into(), Err(_) => return fail(&mut env, "mls_conversation_id_invalid") };
    let mut key_bytes = match env.convert_byte_array(&key) { Ok(v) => v, Err(_) => return fail(&mut env, "native_mls_storage_key_invalid") };
    let result = catch_unwind(AssertUnwindSafe(|| {
        if key_bytes.len() != STORAGE_KEY_BYTES { return Err("native_mls_storage_key_length_invalid".to_owned()); }
        let mut storage_key = [0u8; STORAGE_KEY_BYTES];
        storage_key.copy_from_slice(&key_bytes);
        let loaded = crate::storage::load_conversation_group_mapping(
            &path, &storage_key, &conversation_id,
        );
        storage_key.zeroize();
        loaded
    }));
    key_bytes.zeroize();
    match result {
        Ok(Ok(None)) => std::ptr::null_mut(),
        Ok(Ok(Some(mut bytes))) => {
            let output = match env.byte_array_from_slice(&bytes) {
                Ok(value) => value,
                Err(_) => { bytes.zeroize(); return fail(&mut env, "mls_group_id_output_failed"); }
            };
            bytes.zeroize();
            output.into_raw()
        }
        Ok(Err(error)) => fail(&mut env, &error),
        Err(_) => fail(&mut env, "native_mls_internal_error"),
    }
}
