use crate::{
    key_package::{encode_base64url_no_pad, valid_account_id, valid_fingerprint, valid_uuid, validate_device_key_package},
    storage::SkyMlsSqliteProvider,
};
use openmls::prelude::{
    BasicCredential, CredentialWithKey, GroupId, KeyPackageIn, MlsGroup, MlsGroupCreateConfig,
    MlsGroupJoinConfig, MlsMessageBodyIn, MlsMessageIn, ProcessedMessageContent, ProtocolVersion,
    StagedWelcome,
};
use openmls::prelude::tls_codec::{Deserialize, Serialize};
use openmls_traits::signatures::Signer;
use openmls_traits::OpenMlsProvider;
use serde::Serialize as SerdeSerialize;
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

#[derive(SerdeSerialize)]
#[serde(rename_all = "camelCase")]
struct SkyDeviceCredential<'a> {
    version: u8,
    account_public_id: &'a str,
    device_id: &'a str,
    signing_key_fingerprint: &'a str,
}

fn open_provider(path: &str, storage_key: &[u8; 32]) -> Result<SkyMlsSqliteProvider, String> {
    if path.is_empty() || path.len() > 4096 || !std::path::Path::new(path).is_absolute() {
        return Err("native_mls_database_path_invalid".to_owned());
    }
    SkyMlsSqliteProvider::open_existing_database(path, storage_key)
}

fn parse_group_id(encoded: &[u8]) -> Result<GroupId, String> {
    if encoded.is_empty() || encoded.len() > 256 {
        return Err("mls_group_id_invalid".to_owned());
    }
    let mut input = encoded;
    let group_id = GroupId::tls_deserialize(&mut input)
        .map_err(|_| "mls_group_id_invalid".to_owned())?;
    if !input.is_empty() {
        return Err("mls_group_id_trailing_bytes".to_owned());
    }
    Ok(group_id)
}

/// Creates a local MLS group, adds one authenticated remote device, and
/// persists the creator's post-commit state. The caller routes Welcome only
/// to the recipient and routes Commit to existing group members.
pub fn create_group_and_add_member<S: Signer>(
    path: &str,
    storage_key: &[u8; 32],
    signer: &S,
    account_public_id: &str,
    device_id: &str,
    signing_key_fingerprint: &str,
    signing_public_key: &[u8],
    recipient_account_public_id: &str,
    recipient_device_id: &str,
    recipient_signing_key_fingerprint: &str,
    recipient_signing_public_key: &[u8],
    recipient_key_package: &[u8],
) -> Result<(Vec<u8>, Vec<u8>, Vec<u8>), String> {
    if !valid_account_id(account_public_id) || !valid_uuid(device_id) {
        return Err("mls_local_device_identity_invalid".to_owned());
    }
    if !valid_fingerprint(signing_key_fingerprint) || signing_public_key.len() != 32 {
        return Err("mls_local_signing_key_invalid".to_owned());
    }
    if encode_base64url_no_pad(&Sha256::digest(signing_public_key)) != signing_key_fingerprint {
        return Err("mls_local_signing_key_fingerprint_mismatch".to_owned());
    }
    validate_device_key_package(
        recipient_key_package,
        recipient_account_public_id,
        recipient_device_id,
        recipient_signing_key_fingerprint,
        recipient_signing_public_key,
    )?;

    let provider = open_provider(path, storage_key)?;
    provider.crypto().supports(crate::sky_ciphersuite())
        .map_err(|_| "native_mls_ciphersuite_unavailable".to_owned())?;

    let credential_identity = SkyDeviceCredential {
        version: 1,
        account_public_id,
        device_id,
        signing_key_fingerprint,
    };
    let mut identity_bytes = serde_json::to_vec(&credential_identity)
        .map_err(|_| "mls_device_credential_encoding_failed".to_owned())?;
    let credential = BasicCredential::new(identity_bytes.clone());
    identity_bytes.zeroize();
    let credential_with_key = CredentialWithKey {
        credential: credential.into(),
        signature_key: signing_public_key.to_vec().into(),
    };
    let config = MlsGroupCreateConfig::builder()
        .ciphersuite(crate::sky_ciphersuite())
        .use_ratchet_tree_extension(true)
        .build();
    let mut group = MlsGroup::new(&provider, signer, &config, credential_with_key)
        .map_err(|_| "mls_group_create_failed".to_owned())?;

    let mut package_input = recipient_key_package;
    let package_in = KeyPackageIn::tls_deserialize(&mut package_input)
        .map_err(|_| "mls_key_package_deserialization_failed".to_owned())?;
    if !package_input.is_empty() {
        return Err("mls_key_package_trailing_bytes".to_owned());
    }
    let package = package_in
        .validate(provider.crypto(), ProtocolVersion::Mls10)
        .map_err(|_| "mls_key_package_signature_invalid".to_owned())?;

    let (commit, welcome, _group_info) = group
        .add_members(&provider, signer, std::slice::from_ref(&package))
        .map_err(|_| "mls_group_add_member_failed".to_owned())?;
    let mut group_id = group.group_id().tls_serialize_detached()
        .map_err(|_| "mls_group_id_serialization_failed".to_owned())?;
    let mut commit_bytes = commit.tls_serialize_detached()
        .map_err(|_| "mls_commit_serialization_failed".to_owned())?;
    let mut welcome_bytes = welcome.tls_serialize_detached()
        .map_err(|_| "mls_welcome_serialization_failed".to_owned())?;
    group.merge_pending_commit(&provider)
        .map_err(|_| "mls_group_commit_merge_failed".to_owned())?;

    if group_id.is_empty() || group_id.len() > 256 ||
        commit_bytes.is_empty() || welcome_bytes.is_empty() ||
        commit_bytes.len() > 256 * 1024 || welcome_bytes.len() > 256 * 1024 {
        group_id.zeroize();
        commit_bytes.zeroize();
        welcome_bytes.zeroize();
        return Err("mls_group_bootstrap_payload_invalid".to_owned());
    }
    Ok((group_id, commit_bytes, welcome_bytes))
}

/// Joins a local SQLCipher store from a TLS-serialized MLS Welcome.
pub fn join_group_from_welcome(
    path: &str,
    storage_key: &[u8; 32],
    welcome_bytes: &[u8],
) -> Result<Vec<u8>, String> {
    if welcome_bytes.is_empty() || welcome_bytes.len() > 256 * 1024 {
        return Err("mls_welcome_size_invalid".to_owned());
    }
    let provider = open_provider(path, storage_key)?;
    let mut input = welcome_bytes;
    let message = MlsMessageIn::tls_deserialize(&mut input)
        .map_err(|_| "mls_welcome_deserialization_failed".to_owned())?;
    if !input.is_empty() {
        return Err("mls_welcome_trailing_bytes".to_owned());
    }
    let welcome = match message.extract() {
        MlsMessageBodyIn::Welcome(value) => value,
        _ => return Err("mls_welcome_message_type_invalid".to_owned()),
    };
    let staged = StagedWelcome::new_from_welcome(
        &provider,
        &MlsGroupJoinConfig::default(),
        welcome,
        None,
    ).map_err(|_| "mls_welcome_join_failed".to_owned())?;
    let group = staged.into_group(&provider)
        .map_err(|_| "mls_welcome_group_persist_failed".to_owned())?;
    group.group_id().tls_serialize_detached()
        .map_err(|_| "mls_group_id_serialization_failed".to_owned())
}

/// Encrypts UTF-8 application bytes using a persisted MLS group.
pub fn encrypt_application_message<S: Signer>(
    path: &str,
    storage_key: &[u8; 32],
    group_id_bytes: &[u8],
    signer: &S,
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    if plaintext.is_empty() || plaintext.len() > 64 * 1024 {
        return Err("mls_application_plaintext_size_invalid".to_owned());
    }
    let provider = open_provider(path, storage_key)?;
    let group_id = parse_group_id(group_id_bytes)?;
    let mut group = MlsGroup::load(provider.storage(), &group_id)
        .map_err(|_| "mls_group_load_failed".to_owned())?
        .ok_or_else(|| "mls_group_not_found".to_owned())?;
    let message = group.create_message(&provider, signer, plaintext)
        .map_err(|_| "mls_application_encrypt_failed".to_owned())?;
    let mut encoded = message.tls_serialize_detached()
        .map_err(|_| "mls_application_serialization_failed".to_owned())?;
    if encoded.is_empty() || encoded.len() > 256 * 1024 {
        encoded.zeroize();
        return Err("mls_application_ciphertext_size_invalid".to_owned());
    }
    Ok(encoded)
}

/// Authenticates and decrypts one MLS application message. Replays and
/// ciphertext tampering are rejected by OpenMLS before plaintext is returned.
pub fn decrypt_application_message(
    path: &str,
    storage_key: &[u8; 32],
    group_id_bytes: &[u8],
    ciphertext: &[u8],
) -> Result<Vec<u8>, String> {
    if ciphertext.is_empty() || ciphertext.len() > 256 * 1024 {
        return Err("mls_application_ciphertext_size_invalid".to_owned());
    }
    let provider = open_provider(path, storage_key)?;
    let group_id = parse_group_id(group_id_bytes)?;
    let mut group = MlsGroup::load(provider.storage(), &group_id)
        .map_err(|_| "mls_group_load_failed".to_owned())?
        .ok_or_else(|| "mls_group_not_found".to_owned())?;
    let mut input = ciphertext;
    let message = MlsMessageIn::tls_deserialize(&mut input)
        .map_err(|_| "mls_application_deserialization_failed".to_owned())?;
    if !input.is_empty() {
        return Err("mls_application_trailing_bytes".to_owned());
    }
    let protocol_message = message.try_into_protocol_message()
        .map_err(|_| "mls_application_protocol_message_invalid".to_owned())?;
    let processed = group.process_message(&provider, protocol_message)
        .map_err(|_| "mls_application_authentication_failed".to_owned())?;
    match processed.into_content() {
        ProcessedMessageContent::ApplicationMessage(application) => {
            let plaintext = application.into_bytes();
            if plaintext.is_empty() || plaintext.len() > 64 * 1024 {
                return Err("mls_application_plaintext_size_invalid".to_owned());
            }
            Ok(plaintext)
        }
        _ => Err("mls_application_message_type_invalid".to_owned()),
    }
}
