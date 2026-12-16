use crate::{
    key_package::{encode_base64url_no_pad, valid_account_id, valid_fingerprint, valid_uuid, validate_device_key_package},
    storage::{
        find_mls_welcome_delivery_on_connection, find_pending_mls_outgoing_on_connection,
        insert_pending_mls_outgoing_on_connection, insert_pending_mls_validation_on_connection,
        insert_pending_mls_welcome_ack_on_connection, load_conversation_group_mapping_on_connection,
        save_conversation_group_mapping_on_connection, with_transactional_provider,
        SkyMlsSqliteProvider, SkyPendingMlsOutgoingMessage, SkyPendingMlsValidation,
    },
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


/// Atomically join a Welcome, bind its conversation, and stage the server ACK.
/// The acknowledged delivery marker is retained so a replayed page is idempotent.
pub fn join_group_from_welcome_and_stage_ack(
    path: &str,
    storage_key: &[u8; 32],
    conversation_id: &str,
    delivery_id: &str,
    message_digest: &str,
    welcome_bytes: &[u8],
) -> Result<Vec<u8>, String> {
    if !valid_uuid(conversation_id) || !valid_uuid(delivery_id) ||
        !crate::key_package::valid_fingerprint(message_digest) {
        return Err("mls_welcome_delivery_input_invalid".to_owned());
    }
    if welcome_bytes.is_empty() || welcome_bytes.len() > 256 * 1024 {
        return Err("mls_welcome_size_invalid".to_owned());
    }
    let actual_digest = encode_base64url_no_pad(&Sha256::digest(welcome_bytes));
    if actual_digest != message_digest {
        return Err("mls_welcome_digest_mismatch".to_owned());
    }

    with_transactional_provider(path, storage_key, |provider, connection| {
        if let Some((stored_digest, stored_group_id, _acknowledged)) =
            find_mls_welcome_delivery_on_connection(connection, conversation_id, delivery_id)?
        {
            if stored_digest != message_digest {
                return Err("mls_welcome_delivery_conflict".to_owned());
            }
            let mapping = load_conversation_group_mapping_on_connection(connection, conversation_id)?;
            if mapping.as_deref() != Some(stored_group_id.as_slice()) {
                return Err("mls_welcome_group_mapping_conflict".to_owned());
            }
            let parsed_group_id = parse_group_id(&stored_group_id)?;
            let _group = MlsGroup::load(provider.storage(), &parsed_group_id)
                .map_err(|_| "mls_welcome_group_state_read_failed".to_owned())?
                .ok_or_else(|| "mls_welcome_group_state_missing".to_owned())?;
            return Ok(stored_group_id);
        }
        if load_conversation_group_mapping_on_connection(connection, conversation_id)?.is_some() {
            return Err("mls_welcome_delivery_untracked_conflict".to_owned());
        }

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
            provider,
            &MlsGroupJoinConfig::default(),
            welcome,
            None,
        ).map_err(|_| "mls_welcome_join_failed".to_owned())?;
        let group = staged.into_group(provider)
            .map_err(|_| "mls_welcome_group_persist_failed".to_owned())?;
        let group_id = group.group_id().tls_serialize_detached()
            .map_err(|_| "mls_group_id_serialization_failed".to_owned())?;
        save_conversation_group_mapping_on_connection(connection, conversation_id, &group_id)?;
        insert_pending_mls_welcome_ack_on_connection(
            connection, conversation_id, delivery_id, message_digest, &group_id,
        )?;
        Ok(group_id)
    })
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


/// Encrypt one outgoing message and stage its ciphertext/plaintext in SQLCipher
/// in the same transaction as the OpenMLS sender-ratchet update. Repeating the
/// same client ID returns the exact staged ciphertext without advancing again.
pub fn encrypt_application_message_and_stage_outbox<S: Signer>(
    path: &str,
    storage_key: &[u8; 32],
    conversation_id: &str,
    client_message_id: &str,
    sender_public_id: &str,
    created_at: i64,
    group_id_bytes: &[u8],
    signer: &S,
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    if !valid_uuid(conversation_id)
        || !valid_uuid(client_message_id)
        || !valid_account_id(sender_public_id)
        || created_at < 0
        || plaintext.is_empty()
        || plaintext.len() > 64 * 1024
    {
        return Err("mls_outgoing_message_invalid".to_owned());
    }
    let parsed_group_id = parse_group_id(group_id_bytes)?;
    with_transactional_provider(path, storage_key, |provider, connection| {
        if let Some(existing) = find_pending_mls_outgoing_on_connection(
            connection, conversation_id, client_message_id,
        )? {
            if existing.sender_public_id != sender_public_id
                || existing.created_at != created_at
                || existing.group_id.as_slice() != group_id_bytes
                || existing.plaintext.as_slice() != plaintext
            {
                return Err("mls_outgoing_outbox_id_conflict".to_owned());
            }
            return Ok(existing.ciphertext.clone());
        }
        // Keep only one unaccepted sender-ratchet step per conversation. This
        // prevents parallel UI sends from staging a later MLS epoch before an
        // earlier ciphertext has been accepted by transport.
        let pending_count: i64 = connection.query_row(
            "SELECT COUNT(*) FROM sky_mls_outgoing_outbox WHERE conversation_id = ?1",
            [conversation_id],
            |row| row.get(0),
        ).map_err(|_| "mls_outgoing_outbox_count_failed".to_owned())?;
        if pending_count != 0 {
            return Err("mls_outgoing_message_pending".to_owned());
        }
        let already_completed: i64 = connection.query_row(
            "SELECT COUNT(*) FROM sky_mls_conversation_messages
             WHERE conversation_id = ?1 AND client_message_id = ?2",
            rusqlite::params![conversation_id, client_message_id],
            |row| row.get(0),
        ).map_err(|_| "mls_outgoing_history_lookup_failed".to_owned())?;
        if already_completed != 0 {
            return Err("mls_outgoing_message_id_already_completed".to_owned());
        }
        let mapping = load_conversation_group_mapping_on_connection(connection, conversation_id)?
            .ok_or_else(|| "mls_conversation_not_initialized".to_owned())?;
        if mapping.as_slice() != group_id_bytes {
            return Err("mls_conversation_group_mapping_conflict".to_owned());
        }
        let mut group = MlsGroup::load(provider.storage(), &parsed_group_id)
            .map_err(|_| "mls_group_load_failed".to_owned())?
            .ok_or_else(|| "mls_group_not_found".to_owned())?;
        let message = group.create_message(provider, signer, plaintext)
            .map_err(|_| "mls_application_encrypt_failed".to_owned())?;
        let mut ciphertext = message.tls_serialize_detached()
            .map_err(|_| "mls_application_serialization_failed".to_owned())?;
        if ciphertext.is_empty() || ciphertext.len() > 256 * 1024 {
            ciphertext.zeroize();
            return Err("mls_application_ciphertext_size_invalid".to_owned());
        }
        let pending = SkyPendingMlsOutgoingMessage {
            client_message_id: client_message_id.to_owned(),
            sender_public_id: sender_public_id.to_owned(),
            created_at,
            group_id: group_id_bytes.to_vec(),
            ciphertext: ciphertext.clone(),
            plaintext: plaintext.to_vec(),
        };
        if let Err(error) = insert_pending_mls_outgoing_on_connection(
            connection, conversation_id, &pending,
        ) {
            ciphertext.zeroize();
            return Err(error);
        }
        Ok(ciphertext)
    })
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




/// Process an incoming current-epoch application message and persist its
/// sender credential + plaintext in the SQLCipher validation inbox in the
/// SAME transaction as OpenMLS secret-tree/ratchet state.
pub fn process_application_message_into_validation_queue(
    path: &str,
    storage_key: &[u8; 32],
    group_id_bytes: &[u8],
    conversation_id: &str,
    delivery_id: &str,
    client_message_id: &str,
    message_digest: &str,
    created_at: i64,
    ciphertext: &[u8],
) -> Result<(), String> {
    if !valid_uuid(conversation_id) ||
        !valid_uuid(delivery_id) ||
        !valid_uuid(client_message_id) ||
        !valid_fingerprint(message_digest) ||
        created_at < 0 ||
        ciphertext.is_empty() || ciphertext.len() > 256 * 1024 {
        return Err("mls_pending_validation_metadata_invalid".to_owned());
    }
    let actual_digest = encode_base64url_no_pad(&Sha256::digest(ciphertext));
    if actual_digest != message_digest {
        return Err("mls_pending_validation_message_digest_mismatch".to_owned());
    }

    with_transactional_provider(path, storage_key, |provider, connection| {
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
        let processed = group.process_message(provider, protocol_message)
            .map_err(|_| "mls_application_authentication_failed".to_owned())?;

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

        let mut pending = SkyPendingMlsValidation {
            conversation_id: conversation_id.to_owned(),
            delivery_id: delivery_id.to_owned(),
            client_message_id: client_message_id.to_owned(),
            message_digest: message_digest.to_owned(),
            credential_identity: std::mem::take(&mut credential_identity),
            signature_public_key: std::mem::take(&mut signature_public_key),
            created_at,
            plaintext: std::mem::take(&mut plaintext),
            state: 0,
            failure_code: None,
        };
        let save_result = insert_pending_mls_validation_on_connection(connection, &pending);
        pending.credential_identity.zeroize();
        pending.signature_public_key.zeroize();
        pending.plaintext.zeroize();
        save_result
    })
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
        let conversation_id = "723e4567-e89b-42d3-a456-426614174000";
        let welcome_delivery_id = "823e4567-e89b-42d3-a456-426614174000";
        let welcome_digest = encode_base64url_no_pad(&Sha256::digest(&welcome));
        let bob_group_id = join_group_from_welcome_and_stage_ack(
            bob_path.to_str().unwrap(), &TEST_KEY, conversation_id,
            welcome_delivery_id, &welcome_digest, &welcome,
        ).expect("join Bob and atomically stage Welcome ACK");
        assert_eq!(bob_group_id, group_id, "both clients must join the same MLS group");
        assert_eq!(
            crate::storage::load_conversation_group_mapping(
                bob_path.to_str().unwrap(), &TEST_KEY, conversation_id,
            ).expect("load durable Welcome group binding").as_deref(),
            Some(group_id.as_slice()),
        );
        assert_eq!(
            crate::storage::list_pending_mls_welcome_ack_ids(
                bob_path.to_str().unwrap(), &TEST_KEY, conversation_id, 50,
            ).expect("load pending Welcome ACK"),
            vec![welcome_delivery_id.to_owned()],
        );
        let retried_group_id = join_group_from_welcome_and_stage_ack(
            bob_path.to_str().unwrap(), &TEST_KEY, conversation_id,
            welcome_delivery_id, &welcome_digest, &welcome,
        ).expect("retry Welcome join idempotently");
        assert_eq!(retried_group_id, bob_group_id);
        crate::storage::mark_pending_mls_welcome_acknowledged(
            bob_path.to_str().unwrap(), &TEST_KEY, conversation_id,
            welcome_delivery_id, &welcome_digest,
        ).expect("mark Welcome ACK after server confirmation");
        assert!(
            crate::storage::list_pending_mls_welcome_ack_ids(
                bob_path.to_str().unwrap(), &TEST_KEY, conversation_id, 50,
            ).expect("query after Welcome ACK").is_empty(),
        );
        let replayed_group_id = join_group_from_welcome_and_stage_ack(
            bob_path.to_str().unwrap(), &TEST_KEY, conversation_id,
            welcome_delivery_id, &welcome_digest, &welcome,
        ).expect("replayed Welcome after ACK");
        assert_eq!(replayed_group_id, bob_group_id);
        assert!(
            crate::storage::list_pending_mls_welcome_ack_ids(
                bob_path.to_str().unwrap(), &TEST_KEY, conversation_id, 50,
            ).expect("no pending ACK after replay").is_empty(),
        );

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


        // A failed pending-inbox insert must roll back OpenMLS' ratchet update.
        let pending_text = b"Atomic MLS receive and SQLCipher validation inbox";
        let mut pending_ciphertext = encrypt_application_message(
            alice_path.to_str().unwrap(), &TEST_KEY, &group_id, &alice_signer, pending_text,
        ).expect("encrypt atomic inbox test message");
        let pending_delivery_id = "523e4567-e89b-42d3-a456-426614174000";
        let pending_client_message_id = "623e4567-e89b-42d3-a456-426614174000";
        let pending_conversation_id = "723e4567-e89b-42d3-a456-426614174000";
        let pending_digest = encode_base64url_no_pad(&Sha256::digest(&pending_ciphertext));
        let bad_credential = serde_json::to_vec(&SkyDeviceCredential {
            version: 1,
            account_public_id: "123456789",
            device_id: "123e4567-e89b-42d3-a456-426614174000",
            signing_key_fingerprint: &alice_fingerprint,
        }).expect("encode pending test credential");
        let rollback = crate::storage::with_transactional_provider(
            bob_path.to_str().unwrap(), &TEST_KEY,
            |provider, connection| {
                let mut input = pending_ciphertext.as_slice();
                let message = MlsMessageIn::tls_deserialize(&mut input)
                    .map_err(|_| "test_message_deserialize_failed".to_owned())?;
                if !input.is_empty() {
                    return Err("test_message_trailing_bytes".to_owned());
                }
                let protocol_message = message.try_into_protocol_message()
                    .map_err(|_| "test_protocol_message_invalid".to_owned())?;
                let test_group_id = parse_group_id(&bob_group_id)?;
                let mut group = MlsGroup::load(provider.storage(), &test_group_id)
                    .map_err(|_| "test_group_load_failed".to_owned())?
                    .ok_or_else(|| "test_group_missing".to_owned())?;
                let _processed = group.process_message(provider, protocol_message)
                    .map_err(|_| "test_message_process_failed".to_owned())?;
                let invalid = SkyPendingMlsValidation {
                    conversation_id: pending_conversation_id.to_owned(),
                    delivery_id: pending_delivery_id.to_owned(),
                    client_message_id: pending_client_message_id.to_owned(),
                    message_digest: pending_digest.clone(),
                    credential_identity: bad_credential.clone(),
                    signature_public_key: alice_public.clone(),
                    created_at: 1_800_000_000_000,
                    plaintext: pending_text.to_vec(),
                    state: 1,
                    failure_code: None,
                };
                insert_pending_mls_validation_on_connection(connection, &invalid)
            },
        );
        assert_eq!(
            rollback.unwrap_err(),
            "mls_pending_validation_new_record_state_invalid",
            "the invalid inbox record must fail after process_message"
        );

        process_application_message_into_validation_queue(
            bob_path.to_str().unwrap(),
            &TEST_KEY,
            &bob_group_id,
            pending_conversation_id,
            pending_delivery_id,
            pending_client_message_id,
            &pending_digest,
            1_800_000_000_000,
            &pending_ciphertext,
        ).expect("same MLS ciphertext must remain processable after transaction rollback");

        let pending = crate::storage::load_pending_mls_validations(
            bob_path.to_str().unwrap(), &TEST_KEY, pending_conversation_id, 10,
        ).expect("load pending validation inbox");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].delivery_id, pending_delivery_id);
        assert_eq!(pending[0].client_message_id, pending_client_message_id);
        assert_eq!(pending[0].credential_identity, bad_credential);
        assert_eq!(pending[0].signature_public_key, alice_public);
        assert_eq!(pending[0].plaintext, pending_text);
        assert_eq!(pending[0].state, 0);

        crate::storage::mark_pending_mls_validation_validated(
            bob_path.to_str().unwrap(), &TEST_KEY, pending_conversation_id,
            pending_delivery_id, &pending_digest, "123456789",
        ).expect("promote registry-validated message");
        let visible = crate::storage::load_conversation_messages(
            bob_path.to_str().unwrap(), &TEST_KEY, pending_conversation_id, 10,
        ).expect("load promoted message history");
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].client_message_id, pending_client_message_id);
        assert_eq!(visible[0].sender_public_id, "123456789");
        assert_eq!(visible[0].plaintext, pending_text);

        // Outgoing encryption and its retry record must commit atomically.
        let outbox_conversation = "923e4567-e89b-42d3-a456-426614174000";
        let outbox_message_id = "a23e4567-e89b-42d3-a456-426614174000";
        let outbox_created_at = 1_800_000_000_321;
        let outbox_plaintext = b"Crash-safe outgoing MLS message";
        crate::storage::save_conversation_group_mapping(
            alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation, &group_id,
        ).expect("bind Alice's outgoing conversation to the existing MLS group");
        let mut outbox_ciphertext = encrypt_application_message_and_stage_outbox(
            alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation,
            outbox_message_id, "123456789", outbox_created_at,
            &group_id, &alice_signer, outbox_plaintext,
        ).expect("encrypt and durably stage outgoing MLS message");
        let mut retried_outbox_ciphertext = encrypt_application_message_and_stage_outbox(
            alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation,
            outbox_message_id, "123456789", outbox_created_at,
            &group_id, &alice_signer, outbox_plaintext,
        ).expect("retry must reuse the exact staged ciphertext");
        assert_eq!(retried_outbox_ciphertext, outbox_ciphertext);
        assert_eq!(
            encrypt_application_message_and_stage_outbox(
                alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation,
                "b23e4567-e89b-42d3-a456-426614174000", "123456789",
                outbox_created_at + 1, &group_id, &alice_signer, b"later message",
            ).unwrap_err(),
            "mls_outgoing_message_pending",
            "a later message must not advance the sender ratchet before the older one is accepted",
        );
        let queued = crate::storage::load_pending_mls_outgoing(
            alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation, 50,
        ).expect("load durable outgoing outbox");
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].client_message_id, outbox_message_id);
        assert_eq!(queued[0].sender_public_id, "123456789");
        assert_eq!(queued[0].created_at, outbox_created_at);
        assert_eq!(queued[0].ciphertext, outbox_ciphertext);
        assert_eq!(queued[0].plaintext, outbox_plaintext);
        let mut outbox_recovered = decrypt_application_message(
            bob_path.to_str().unwrap(), &TEST_KEY, &bob_group_id, &outbox_ciphertext,
        ).expect("recipient decrypts the staged ciphertext");
        assert_eq!(outbox_recovered, outbox_plaintext);
        crate::storage::complete_pending_mls_outgoing(
            alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation, outbox_message_id,
        ).expect("promote accepted outgoing message into history");
        crate::storage::complete_pending_mls_outgoing(
            alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation, outbox_message_id,
        ).expect("completion retry is idempotent");
        assert!(crate::storage::load_pending_mls_outgoing(
            alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation, 50,
        ).expect("outbox empty after completion").is_empty());
        let mut outbox_history = crate::storage::load_conversation_messages(
            alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation, 50,
        ).expect("load locally accepted outgoing history");
        assert_eq!(outbox_history.len(), 1);
        assert_eq!(outbox_history[0].client_message_id, outbox_message_id);
        assert_eq!(outbox_history[0].sender_public_id, "123456789");
        assert_eq!(outbox_history[0].created_at, outbox_created_at);
        assert_eq!(outbox_history[0].plaintext, outbox_plaintext);
        assert_eq!(
            encrypt_application_message_and_stage_outbox(
                alice_path.to_str().unwrap(), &TEST_KEY, outbox_conversation,
                outbox_message_id, "123456789", outbox_created_at,
                &group_id, &alice_signer, outbox_plaintext,
            ).unwrap_err(),
            "mls_outgoing_message_id_already_completed",
            "a completed client message ID must never encrypt a second MLS packet",
        );
        drop(queued);
        outbox_ciphertext.zeroize();
        retried_outbox_ciphertext.zeroize();
        outbox_recovered.zeroize();
        outbox_history.iter_mut().for_each(|message| message.plaintext.zeroize());

        pending_ciphertext.zeroize();
        fs::remove_file(alice_path).expect("remove isolated Alice test store");
        fs::remove_file(bob_path).expect("remove isolated Bob test store");
    }
}
