use crate::{
    key_package::{encode_base64url_no_pad, valid_account_id, valid_fingerprint, valid_uuid, validate_device_key_package},
    storage::SkyMlsSqliteProvider,
};
use openmls::prelude::{
    BasicCredential, CredentialType, CredentialWithKey, GroupId, KeyPackageIn, MlsGroup, MlsGroupCreateConfig,
    MlsGroupJoinConfig, MlsMessageBodyIn, MlsMessageIn, OpenMlsCrypto, ProcessedMessageContent,
    ProtocolVersion, Sender, StagedWelcome,
};
use openmls::prelude::tls_codec::{Deserialize, Serialize};
use openmls_traits::signatures::Signer;
use openmls_traits::OpenMlsProvider;
use serde::Deserialize as SerdeDeserialize;
use serde::Serialize as SerdeSerialize;
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

#[derive(SerdeDeserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkyDeviceCredentialOwned {
    version: u8,
    account_public_id: String,
    device_id: String,
    signing_key_fingerprint: String,
}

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



/// Decrypts one current-epoch application message and returns a SKY-authenticated
/// sender frame. This is deliberately not wired into the live receive/ack path:
/// callers must durably stage the returned frame before remote registry
/// validation so a transient network failure cannot require replaying an
/// already-consumed MLS ratchet message.
pub fn decrypt_application_message_with_sender_frame(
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

    // This first extraction path deliberately supports only the current epoch.
    // Historical-epoch metadata must be obtained from that epoch's own tree;
    // looking up a leaf in the current tree could attribute an old sender to a
    // different member after a credential update or remove/re-add cycle.
    if processed.epoch() != group.epoch() {
        return Err("mls_sender_credential_historical_epoch_unsupported".to_owned());
    }
    let sender_index = match processed.sender() {
        Sender::Member(index) => *index,
        _ => return Err("mls_sender_type_not_supported".to_owned()),
    };
    let member = group.member_at(sender_index)
        .ok_or_else(|| "mls_sender_member_not_found".to_owned())?;
    if member.index != sender_index || &member.credential != processed.credential() {
        return Err("mls_sender_credential_member_mismatch".to_owned());
    }
    if member.credential.credential_type() != CredentialType::Basic {
        return Err("mls_sender_credential_type_unsupported".to_owned());
    }

    let mut credential_identity = member.credential.serialized_content().to_vec();
    let mut signature_public_key = member.signature_key;
    if credential_identity.is_empty() || credential_identity.len() > 6 * 1024 ||
        signature_public_key.len() != 32 {
        credential_identity.zeroize();
        signature_public_key.zeroize();
        return Err("mls_sender_credential_size_invalid".to_owned());
    }
    let identity: SkyDeviceCredentialOwned = match serde_json::from_slice(&credential_identity) {
        Ok(value) => value,
        Err(_) => {
            credential_identity.zeroize();
            signature_public_key.zeroize();
            return Err("mls_sender_credential_identity_invalid".to_owned());
        }
    };
    let fingerprint = encode_base64url_no_pad(&Sha256::digest(&signature_public_key));
    if identity.version != 1 ||
        !valid_account_id(&identity.account_public_id) ||
        !valid_uuid(&identity.device_id) ||
        !valid_fingerprint(&identity.signing_key_fingerprint) ||
        identity.signing_key_fingerprint != fingerprint {
        credential_identity.zeroize();
        signature_public_key.zeroize();
        return Err("mls_sender_credential_identity_mismatch".to_owned());
    }

    let mut plaintext = match processed.into_content() {
        ProcessedMessageContent::ApplicationMessage(application) => application.into_bytes(),
        _ => {
            credential_identity.zeroize();
            signature_public_key.zeroize();
            return Err("mls_application_message_type_invalid".to_owned());
        }
    };
    if plaintext.is_empty() || plaintext.len() > 64 * 1024 {
        credential_identity.zeroize();
        signature_public_key.zeroize();
        plaintext.zeroize();
        return Err("mls_application_plaintext_size_invalid".to_owned());
    }

    // SKYA1 = magic(5) | identity length(u32 BE) | BasicCredential identity |
    // Ed25519 public key(32) | plaintext length(u32 BE) | plaintext.
    let mut frame = Vec::with_capacity(5 + 4 + credential_identity.len() + 32 + 4 + plaintext.len());
    frame.extend_from_slice(b"SKYA1");
    frame.extend_from_slice(&(credential_identity.len() as u32).to_be_bytes());
    frame.extend_from_slice(&credential_identity);
    frame.extend_from_slice(&signature_public_key);
    frame.extend_from_slice(&(plaintext.len() as u32).to_be_bytes());
    frame.extend_from_slice(&plaintext);

    credential_identity.zeroize();
    signature_public_key.zeroize();
    plaintext.zeroize();
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;
    use openmls_basic_credential::SignatureKeyPair;
    use std::{fs, path::PathBuf, sync::atomic::{AtomicU64, Ordering}};

    static NEXT_GROUP_TEST_DB: AtomicU64 = AtomicU64::new(0);
    const TEST_KEY: [u8; 32] = [0x4b; 32];

    fn test_path(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "sky-mls-group-{label}-{}-{}.db",
            std::process::id(),
            NEXT_GROUP_TEST_DB.fetch_add(1, Ordering::Relaxed),
        ))
    }

    #[test]
    fn native_group_bootstrap_welcome_and_application_message_roundtrip() {
        let alice_path = test_path("alice");
        let bob_path = test_path("bob");
        let alice_store = SkyMlsSqliteProvider::initialize_new_database(&alice_path, &TEST_KEY)
            .expect("initialize isolated Alice store");
        let bob_store = SkyMlsSqliteProvider::initialize_new_database(&bob_path, &TEST_KEY)
            .expect("initialize isolated Bob store");
        drop(alice_store);
        drop(bob_store);

        let alice_signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("create isolated Alice signer");
        let alice_public = alice_signer.to_public_vec();
        let alice_fingerprint = encode_base64url_no_pad(&Sha256::digest(&alice_public));
        let bob_signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("create isolated Bob signer");
        let bob_public = bob_signer.to_public_vec();
        let bob_fingerprint = encode_base64url_no_pad(&Sha256::digest(&bob_public));

        let bob_package = crate::key_package::generate_device_key_package(
            bob_path.to_str().unwrap(), &TEST_KEY, &bob_signer,
            "123456788", "123e4567-e89b-42d3-a456-426614174001",
            &bob_fingerprint, &bob_public,
        ).expect("create Bob device-bound test KeyPackage");

        let (group_id, _commit, welcome) = create_group_and_add_member(
            alice_path.to_str().unwrap(), &TEST_KEY, &alice_signer,
            "123456789", "123e4567-e89b-42d3-a456-426614174000",
            &alice_fingerprint, &alice_public,
            "123456788", "123e4567-e89b-42d3-a456-426614174001",
            &bob_fingerprint, &bob_public, &bob_package,
        ).expect("create Alice group and add authenticated Bob");
        let bob_group_id = join_group_from_welcome(
            bob_path.to_str().unwrap(), &TEST_KEY, &welcome,
        ).expect("join Bob from Welcome");
        assert_eq!(bob_group_id, group_id, "both clients must join the same MLS group");

        let plaintext = b"SKY native Kotlin bridge is next";
        let ciphertext = encrypt_application_message(
            alice_path.to_str().unwrap(), &TEST_KEY, &group_id, &alice_signer, plaintext,
        ).expect("encrypt native MLS application message");
        assert_ne!(ciphertext, plaintext);
        let recovered = decrypt_application_message(
            bob_path.to_str().unwrap(), &TEST_KEY, &bob_group_id, &ciphertext,
        ).expect("decrypt native MLS application message");
        assert_eq!(recovered, plaintext);
        assert!(
            decrypt_application_message(
                bob_path.to_str().unwrap(), &TEST_KEY, &bob_group_id, &ciphertext,
            ).is_err(),
            "a replayed application message must be rejected"
        );

        let credential_frame_plaintext = b"Authenticated SKY sender metadata";
        let credential_frame_ciphertext = encrypt_application_message(
            alice_path.to_str().unwrap(), &TEST_KEY, &group_id, &alice_signer,
            credential_frame_plaintext,
        ).expect("encrypt sender-metadata test message");
        let mut sender_frame = decrypt_application_message_with_sender_frame(
            bob_path.to_str().unwrap(), &TEST_KEY, &bob_group_id,
            &credential_frame_ciphertext,
        ).expect("decrypt and extract authenticated current-epoch sender");

        assert_eq!(&sender_frame[..5], b"SKYA1");
        let identity_len = u32::from_be_bytes(sender_frame[5..9].try_into().unwrap()) as usize;
        assert!(identity_len > 0 && identity_len <= 6 * 1024);
        let identity_start = 9;
        let identity_end = identity_start + identity_len;
        let key_end = identity_end + 32;
        let length_end = key_end + 4;
        assert!(sender_frame.len() >= length_end);
        let expected_identity = serde_json::to_vec(&SkyDeviceCredential {
            version: 1,
            account_public_id: "123456789",
            device_id: "123e4567-e89b-42d3-a456-426614174000",
            signing_key_fingerprint: &alice_fingerprint,
        }).expect("encode expected Alice device credential");
        assert_eq!(&sender_frame[identity_start..identity_end], expected_identity.as_slice());
        assert_eq!(&sender_frame[identity_end..key_end], alice_public.as_slice());
        let plaintext_len = u32::from_be_bytes(sender_frame[key_end..length_end].try_into().unwrap()) as usize;
        assert_eq!(plaintext_len, credential_frame_plaintext.len());
        assert_eq!(length_end + plaintext_len, sender_frame.len());
        assert_eq!(&sender_frame[length_end..], credential_frame_plaintext);
        sender_frame.zeroize();

        fs::remove_file(alice_path).expect("remove isolated Alice test store");
        fs::remove_file(bob_path).expect("remove isolated Bob test store");
    }
}
