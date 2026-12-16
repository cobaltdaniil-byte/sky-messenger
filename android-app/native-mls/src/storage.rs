use openmls_basic_credential::SignatureKeyPair;
use openmls::prelude::tls_codec::Deserialize;
use openmls_rust_crypto::RustCrypto;
use openmls_sqlite_storage::{Codec, Connection, SqliteStorageProvider};
use openmls_traits::OpenMlsProvider;
use serde::{de::DeserializeOwned, Deserialize as SerdeDeserialize, Serialize};
use rusqlite::{params, OpenFlags, OptionalExtension};
use std::fmt::Write as FmtWrite;
use std::fs::OpenOptions;
use std::path::Path;
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

const SKY_STORAGE_META_TABLE: &str = "sky_mls_storage_meta";
const SKY_STORAGE_FORMAT_VERSION: i64 = 1;

#[derive(Default)]
pub struct SkyJsonCodec;

impl Codec for SkyJsonCodec {
    type Error = serde_json::Error;

    fn to_vec<T: Serialize>(value: &T) -> Result<Vec<u8>, Self::Error> {
        serde_json::to_vec(value)
    }

    fn from_slice<T: DeserializeOwned>(slice: &[u8]) -> Result<T, Self::Error> {
        serde_json::from_slice(slice)
    }
}

/// OpenMLS 0.9 provider using RustCrypto and a caller-supplied SQLCipher
/// connection. This type never creates, derives, persists, or rotates keys.
pub struct SkyMlsSqliteProvider {
    crypto: RustCrypto,
    storage: SqliteStorageProvider<SkyJsonCodec, Connection>,
}

impl SkyMlsSqliteProvider {
    fn apply_key(connection: &Connection, key: &[u8; 32]) -> Result<(), String> {
        let mut hex_key = String::with_capacity(64);
        for byte in key {
            write!(&mut hex_key, "{byte:02x}")
                .map_err(|_| "storage_key_encoding_failed".to_owned())?;
        }
        let mut pragma = format!("PRAGMA key = \"x'{hex_key}'\";");
        let apply_result = connection.execute_batch(&pragma);
        pragma.zeroize();
        hex_key.zeroize();
        apply_result.map_err(|_| "storage_key_apply_failed".to_owned())
    }

    /// Create a brand-new encrypted database. Exclusive create prevents
    /// accidentally replacing an existing account's local MLS state.
    pub fn initialize_new_database(
        path: impl AsRef<Path>,
        key: &[u8; 32],
    ) -> Result<Self, String> {
        // Atomically reserve a new path; rusqlite 0.37 does not expose
        // SQLITE_OPEN_EXCLUSIVE, so use create_new before opening without CREATE.
        let path = path.as_ref();
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|_| "storage_new_database_create_failed".to_owned())?;
        drop(file);

        let initialized = (|| {
            let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
                .map_err(|_| "storage_new_database_open_failed".to_owned())?;
            Self::apply_key(&connection, key)?;
            Self::initialize_keyed_connection(connection)
        })();

        if initialized.is_err() {
            // Safe: this invocation exclusively created the file.
            let _ = std::fs::remove_file(path);
        }
        initialized
    }

    /// Open an existing encrypted database without SQLITE_OPEN_CREATE.
    pub fn open_existing_database(
        path: impl AsRef<Path>,
        key: &[u8; 32],
    ) -> Result<Self, String> {
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|_| "storage_existing_database_open_failed".to_owned())?;
        Self::apply_key(&connection, key)?;
        Self::open_keyed_connection(connection)
    }

    /// Load the account/device signing identity from the encrypted OpenMLS store.
    /// Creation is an explicit one-time operation; callers must pass false on
    /// subsequent opens so missing metadata can never trigger silent key rotation.
    pub fn ensure_signing_identity(
        path: impl AsRef<Path>,
        key: &[u8; 32],
        allow_create: bool,
    ) -> Result<(SignatureKeyPair, Vec<u8>, bool), String> {
        let provider = Self::open_existing_database(&path, key)?;
        let metadata = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|_| "mls_identity_metadata_open_failed".to_owned())?;
        Self::apply_key(&metadata, key)?;
        Self::validate_sqlcipher(&metadata)?;

        let table_exists: i64 = metadata
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'sky_mls_signing_identity'",
                [],
                |row| row.get(0),
            )
            .map_err(|_| "mls_identity_metadata_unreadable".to_owned())?;
        if table_exists == 0 {
            if !allow_create {
                return Err("mls_signing_identity_metadata_missing".to_owned());
            }
            metadata
                .execute_batch(
                    "CREATE TABLE sky_mls_signing_identity (
                        id INTEGER PRIMARY KEY CHECK (id = 1),
                        format_version INTEGER NOT NULL,
                        public_key BLOB NOT NULL
                    );",
                )
                .map_err(|_| "mls_signing_identity_metadata_create_failed".to_owned())?;
        }

        let stored_public_key = metadata
            .query_row(
                "SELECT public_key FROM sky_mls_signing_identity WHERE id = 1 AND format_version = 1",
                [],
                |row| row.get::<_, Vec<u8>>(0),
            )
            .optional()
            .map_err(|_| "mls_signing_identity_metadata_unreadable".to_owned())?;

        match stored_public_key {
            Some(public_key) => {
                if public_key.len() != 32 {
                    return Err("mls_signing_identity_public_key_invalid".to_owned());
                }
                let signer = SignatureKeyPair::read(
                    provider.storage(),
                    &public_key,
                    crate::sky_ciphersuite().signature_algorithm(),
                )
                .ok_or_else(|| "mls_signing_identity_private_key_missing".to_owned())?;
                if signer.to_public_vec() != public_key {
                    return Err("mls_signing_identity_mismatch".to_owned());
                }
                Ok((signer, public_key, false))
            }
            None => {
                if !allow_create {
                    return Err("mls_signing_identity_not_initialized".to_owned());
                }
                let signer = SignatureKeyPair::new(
                    crate::sky_ciphersuite().signature_algorithm(),
                )
                .map_err(|_| "mls_signing_identity_generation_failed".to_owned())?;
                let public_key = signer.to_public_vec();
                if public_key.len() != 32 {
                    return Err("mls_signing_identity_public_key_invalid".to_owned());
                }
                signer
                    .store(provider.storage())
                    .map_err(|_| "mls_signing_identity_persist_failed".to_owned())?;
                metadata
                    .execute(
                        "INSERT INTO sky_mls_signing_identity (id, format_version, public_key) VALUES (1, 1, ?1)",
                        [&public_key],
                    )
                    .map_err(|_| "mls_signing_identity_metadata_persist_failed".to_owned())?;
                Ok((signer, public_key, true))
            }
        }
    }

    fn validate_sqlcipher(connection: &Connection) -> Result<(), String> {
        let cipher_version: String = connection
            .query_row("PRAGMA cipher_version", [], |row| row.get(0))
            .map_err(|_| "sqlcipher_unavailable".to_owned())?;
        if cipher_version.trim().is_empty() {
            return Err("sqlcipher_unavailable".to_owned());
        }

        connection
            .execute_batch("PRAGMA cipher_memory_security = ON;")
            .map_err(|_| "sqlcipher_memory_security_unavailable".to_owned())
    }

    /// Explicitly initialize a new encrypted database. Refuses any database
    /// that already contains user tables; never use this to open existing data.
    fn initialize_keyed_connection(connection: Connection) -> Result<Self, String> {
        Self::validate_sqlcipher(&connection)?;

        let user_table_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |row| row.get(0),
            )
            .map_err(|_| "storage_schema_unreadable".to_owned())?;
        if user_table_count != 0 {
            return Err("storage_not_empty".to_owned());
        }

        let mut connection = connection;
        {
            let mut migrations =
                SqliteStorageProvider::<SkyJsonCodec, &mut Connection>::new(&mut connection);
            migrations
                .run_migrations()
                .map_err(|_| "openmls_storage_migration_failed".to_owned())?;
        }

        connection
            .execute_batch(&format!(
                "CREATE TABLE {SKY_STORAGE_META_TABLE} (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    format_version INTEGER NOT NULL
                );
                INSERT INTO {SKY_STORAGE_META_TABLE} (id, format_version)
                VALUES (1, {SKY_STORAGE_FORMAT_VERSION});"
            ))
            .map_err(|_| "storage_marker_create_failed".to_owned())?;

        let storage = SqliteStorageProvider::<SkyJsonCodec, Connection>::new(connection);
        Ok(Self {
            crypto: RustCrypto::default(),
            storage,
        })
    }

    /// Open an existing encrypted database. The marker is read before any
    /// OpenMLS migrations; a wrong key, empty database, or unknown format fails closed.
    fn open_keyed_connection(connection: Connection) -> Result<Self, String> {
        Self::validate_sqlcipher(&connection)?;

        let format_version: i64 = connection
            .query_row(
                &format!(
                    "SELECT format_version FROM {SKY_STORAGE_META_TABLE} WHERE id = 1"
                ),
                [],
                |row| row.get(0),
            )
            .map_err(|_| "storage_marker_missing_or_unreadable".to_owned())?;
        if format_version != SKY_STORAGE_FORMAT_VERSION {
            return Err("storage_format_version_unsupported".to_owned());
        }

        let mut storage =
            SqliteStorageProvider::<SkyJsonCodec, Connection>::new(connection);
        storage
            .run_migrations()
            .map_err(|_| "openmls_storage_migration_failed".to_owned())?;

        Ok(Self {
            crypto: RustCrypto::default(),
            storage,
        })
    }
}

impl OpenMlsProvider for SkyMlsSqliteProvider {
    type CryptoProvider = RustCrypto;
    type RandProvider = RustCrypto;
    type StorageProvider = SqliteStorageProvider<SkyJsonCodec, Connection>;

    fn storage(&self) -> &Self::StorageProvider {
        &self.storage
    }

    fn crypto(&self) -> &Self::CryptoProvider {
        &self.crypto
    }

    fn rand(&self) -> &Self::RandProvider {
        &self.crypto
    }
}


/// Persist the conversation-to-MLS-group binding inside the same SQLCipher file.
/// Existing mappings are immutable: a different group ID is never silently substituted.
pub fn save_conversation_group_mapping(
    path: &str,
    key: &[u8; 32],
    conversation_id: &str,
    group_id: &[u8],
) -> Result<(), String> {
    if !crate::key_package::valid_uuid(conversation_id) {
        return Err("mls_conversation_id_invalid".to_owned());
    }
    if group_id.is_empty() || group_id.len() > 256 {
        return Err("mls_group_id_invalid".to_owned());
    }
    let mut group_input = group_id;
    let _parsed_group = openmls::prelude::GroupId::tls_deserialize(&mut group_input)
        .map_err(|_| "mls_group_id_invalid".to_owned())?;
    if !group_input.is_empty() {
        return Err("mls_group_id_trailing_bytes".to_owned());
    }
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|_| "storage_existing_database_open_failed".to_owned())?;
    SkyMlsSqliteProvider::apply_key(&connection, key)?;
    SkyMlsSqliteProvider::validate_sqlcipher(&connection)?;
    let version: i64 = connection.query_row(
        "SELECT format_version FROM sky_mls_storage_meta WHERE id = 1",
        [], |row| row.get(0),
    ).map_err(|_| "storage_marker_missing_or_unreadable".to_owned())?;
    if version != SKY_STORAGE_FORMAT_VERSION {
        return Err("storage_format_version_unsupported".to_owned());
    }
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS sky_mls_conversation_groups (
            conversation_id TEXT PRIMARY KEY NOT NULL,
            group_id BLOB NOT NULL,
            created_at INTEGER NOT NULL DEFAULT (unixepoch())
        );",
    ).map_err(|_| "mls_conversation_group_schema_failed".to_owned())?;
    connection.execute(
        "INSERT INTO sky_mls_conversation_groups (conversation_id, group_id)
         VALUES (?1, ?2) ON CONFLICT(conversation_id) DO NOTHING",
        params![conversation_id, group_id],
    ).map_err(|_| "mls_conversation_group_mapping_save_failed".to_owned())?;
    let stored: Vec<u8> = connection.query_row(
        "SELECT group_id FROM sky_mls_conversation_groups WHERE conversation_id = ?1",
        [conversation_id], |row| row.get(0),
    ).map_err(|_| "mls_conversation_group_mapping_read_failed".to_owned())?;
    if stored != group_id {
        return Err("mls_conversation_group_mapping_conflict".to_owned());
    }
    Ok(())
}

/// Reads a conversation's immutable MLS group binding from the encrypted store.
pub fn load_conversation_group_mapping(
    path: &str,
    key: &[u8; 32],
    conversation_id: &str,
) -> Result<Option<Vec<u8>>, String> {
    if !crate::key_package::valid_uuid(conversation_id) {
        return Err("mls_conversation_id_invalid".to_owned());
    }
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|_| "storage_existing_database_open_failed".to_owned())?;
    SkyMlsSqliteProvider::apply_key(&connection, key)?;
    SkyMlsSqliteProvider::validate_sqlcipher(&connection)?;
    let version: i64 = connection.query_row(
        "SELECT format_version FROM sky_mls_storage_meta WHERE id = 1",
        [], |row| row.get(0),
    ).map_err(|_| "storage_marker_missing_or_unreadable".to_owned())?;
    if version != SKY_STORAGE_FORMAT_VERSION {
        return Err("storage_format_version_unsupported".to_owned());
    }
    let table_exists: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sky_mls_conversation_groups'",
        [], |row| row.get(0),
    ).map_err(|_| "mls_conversation_group_schema_unreadable".to_owned())?;
    if table_exists == 0 {
        return Ok(None);
    }
    let stored = connection.query_row(
        "SELECT group_id FROM sky_mls_conversation_groups WHERE conversation_id = ?1",
        [conversation_id], |row| row.get::<_, Vec<u8>>(0),
    ).optional().map_err(|_| "mls_conversation_group_mapping_read_failed".to_owned())?;
    if let Some(bytes) = stored.as_ref() {
        if bytes.is_empty() || bytes.len() > 256 {
            return Err("mls_group_id_invalid".to_owned());
        }
        let mut input = bytes.as_slice();
        let _parsed = openmls::prelude::GroupId::tls_deserialize(&mut input)
            .map_err(|_| "mls_group_id_invalid".to_owned())?;
        if !input.is_empty() {
            return Err("mls_group_id_trailing_bytes".to_owned());
        }
    }
    Ok(stored)
}


/// One locally decrypted conversation message. Plaintext is stored only in the
/// account/device SQLCipher database, never in preferences or transport state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkyStoredMessage {
    pub client_message_id: String,
    pub sender_public_id: String,
    pub created_at: i64,
    pub plaintext: Vec<u8>,
}

/// A message whose MLS ratchet was advanced atomically with this SQLCipher row,
/// but whose sender credential has not yet been accepted by the device registry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkyPendingMlsValidation {
    pub conversation_id: String,
    pub delivery_id: String,
    pub client_message_id: String,
    pub message_digest: String,
    pub credential_identity: Vec<u8>,
    pub signature_public_key: Vec<u8>,
    pub created_at: i64,
    pub plaintext: Vec<u8>,
    /// 0 = validation pending, 1 = validated / acknowledgement pending, 2 = rejected.
    pub state: i64,
    pub failure_code: Option<String>,
}

#[derive(SerdeDeserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkyPendingCredentialIdentity {
    version: u8,
    account_public_id: String,
    device_id: String,
    signing_key_fingerprint: String,
}

/// Transaction-scoped OpenMLS provider. Its storage provider borrows the same
/// SQLCipher connection used for the pending-delivery row, so secret-tree
/// ratchet updates and inbox persistence commit or roll back together.
pub(crate) struct SkyMlsSqliteTransactionalProvider<'a> {
    crypto: RustCrypto,
    storage: SqliteStorageProvider<SkyJsonCodec, &'a Connection>,
}

impl<'a> OpenMlsProvider for SkyMlsSqliteTransactionalProvider<'a> {
    type CryptoProvider = RustCrypto;
    type RandProvider = RustCrypto;
    type StorageProvider = SqliteStorageProvider<SkyJsonCodec, &'a Connection>;

    fn storage(&self) -> &Self::StorageProvider {
        &self.storage
    }

    fn crypto(&self) -> &Self::CryptoProvider {
        &self.crypto
    }

    fn rand(&self) -> &Self::RandProvider {
        &self.crypto
    }
}

const HISTORY_SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS sky_mls_conversation_messages (
        conversation_id TEXT NOT NULL,
        client_message_id TEXT NOT NULL,
        sender_public_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        plaintext BLOB NOT NULL,
        PRIMARY KEY (conversation_id, client_message_id)
    );
    CREATE INDEX IF NOT EXISTS sky_mls_conversation_messages_order
        ON sky_mls_conversation_messages(conversation_id, created_at, client_message_id);

    CREATE TABLE IF NOT EXISTS sky_mls_pending_validation (
        conversation_id TEXT NOT NULL,
        delivery_id TEXT NOT NULL,
        client_message_id TEXT NOT NULL,
        message_digest TEXT NOT NULL,
        credential_identity BLOB NOT NULL,
        signature_public_key BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        plaintext BLOB NOT NULL,
        state INTEGER NOT NULL DEFAULT 0 CHECK (state IN (0, 1, 2)),
        failure_code TEXT,
        PRIMARY KEY (conversation_id, delivery_id)
    );
    CREATE INDEX IF NOT EXISTS sky_mls_pending_validation_order
        ON sky_mls_pending_validation(conversation_id, state, created_at, delivery_id);
";

fn ensure_history_schema(connection: &Connection) -> Result<(), String> {
    connection.execute_batch(HISTORY_SCHEMA)
        .map_err(|_| "mls_history_schema_failed".to_owned())
}

/// Runs an operation with OpenMLS and application inbox writes inside one
/// SQLCipher transaction. OpenMLS state and pending validation rows therefore
/// survive process death together; there is no post-ratchet/pre-queue crash gap.
pub(crate) fn with_transactional_provider<T>(
    path: &str,
    key: &[u8; 32],
    operation: impl FnOnce(
        &SkyMlsSqliteTransactionalProvider<'_>,
        &Connection,
    ) -> Result<T, String>,
) -> Result<T, String> {
    if path.is_empty() || path.len() > 4096 || !Path::new(path).is_absolute() {
        return Err("mls_history_database_path_invalid".to_owned());
    }
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|_| "storage_existing_database_open_failed".to_owned())?;
    SkyMlsSqliteProvider::apply_key(&connection, key)?;
    SkyMlsSqliteProvider::validate_sqlcipher(&connection)?;
    let version: i64 = connection.query_row(
        "SELECT format_version FROM sky_mls_storage_meta WHERE id = 1",
        [], |row| row.get(0),
    ).map_err(|_| "storage_marker_missing_or_unreadable".to_owned())?;
    if version != SKY_STORAGE_FORMAT_VERSION {
        return Err("storage_format_version_unsupported".to_owned());
    }
    {
        let mut migrations = SqliteStorageProvider::<SkyJsonCodec, &Connection>::new(&connection);
        migrations.run_migrations()
            .map_err(|_| "openmls_storage_migration_failed".to_owned())?;
    }
    ensure_history_schema(&connection)?;
    connection.execute_batch("BEGIN IMMEDIATE")
        .map_err(|_| "mls_inbox_transaction_begin_failed".to_owned())?;

    let storage = SqliteStorageProvider::<SkyJsonCodec, &Connection>::new(&connection);
    let provider = SkyMlsSqliteTransactionalProvider {
        crypto: RustCrypto::default(),
        storage,
    };
    let result = operation(&provider, &connection);
    drop(provider);

    match result {
        Ok(value) => {
            if connection.execute_batch("COMMIT").is_err() {
                let _ = connection.execute_batch("ROLLBACK");
                Err("mls_inbox_transaction_commit_failed".to_owned())
            } else {
                Ok(value)
            }
        }
        Err(error) => {
            let rollback = connection.execute_batch("ROLLBACK");
            if rollback.is_err() {
                Err("mls_inbox_transaction_rollback_failed".to_owned())
            } else {
                Err(error)
            }
        }
    }
}

fn validate_pending_mls_validation(item: &SkyPendingMlsValidation) -> Result<(), String> {
    if !crate::key_package::valid_uuid(&item.conversation_id) ||
        !crate::key_package::valid_uuid(&item.delivery_id) ||
        !crate::key_package::valid_uuid(&item.client_message_id) ||
        !crate::key_package::valid_fingerprint(&item.message_digest) ||
        item.credential_identity.is_empty() || item.credential_identity.len() > 6 * 1024 ||
        item.signature_public_key.len() != 32 ||
        item.created_at < 0 ||
        item.plaintext.is_empty() || item.plaintext.len() > 64 * 1024 ||
        !(0..=2).contains(&item.state) {
        return Err("mls_pending_validation_record_invalid".to_owned());
    }
    if let Some(code) = item.failure_code.as_ref() {
        if code.is_empty() || code.len() > 64 ||
            !code.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_') {
            return Err("mls_pending_validation_failure_code_invalid".to_owned());
        }
    }
    if (item.state == 2) != item.failure_code.is_some() {
        return Err("mls_pending_validation_state_invalid".to_owned());
    }
    Ok(())
}

/// Insert a pending row on the exact connection already used by OpenMLS.
/// This is the function the ratchet-processing transaction must call.
pub(crate) fn insert_pending_mls_validation_on_connection(
    connection: &Connection,
    item: &SkyPendingMlsValidation,
) -> Result<(), String> {
    validate_pending_mls_validation(item)?;
    if item.state != 0 || item.failure_code.is_some() {
        return Err("mls_pending_validation_new_record_state_invalid".to_owned());
    }
    let outstanding: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sky_mls_pending_validation
         WHERE conversation_id = ?1 AND state IN (0, 1, 2)",
        [item.conversation_id.as_str()],
        |row| row.get(0),
    ).map_err(|_| "mls_pending_validation_count_failed".to_owned())?;
    if outstanding >= 500 {
        return Err("mls_pending_validation_queue_full".to_owned());
    }
    connection.execute(
        "INSERT INTO sky_mls_pending_validation
         (conversation_id, delivery_id, client_message_id, message_digest, credential_identity,
          signature_public_key, created_at, plaintext, state, failure_code)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, NULL)
         ON CONFLICT(conversation_id, delivery_id) DO NOTHING",
        params![
            item.conversation_id, item.delivery_id, item.client_message_id, item.message_digest,
            item.credential_identity, item.signature_public_key, item.created_at,
            item.plaintext
        ],
    ).map_err(|_| "mls_pending_validation_save_failed".to_owned())?;

    let stored: (String, String, Vec<u8>, Vec<u8>, i64, Vec<u8>) = connection.query_row(
        "SELECT client_message_id, message_digest, credential_identity, signature_public_key,
                created_at, plaintext
         FROM sky_mls_pending_validation
         WHERE conversation_id = ?1 AND delivery_id = ?2",
        params![item.conversation_id, item.delivery_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
    ).map_err(|_| "mls_pending_validation_read_failed".to_owned())?;
    if stored.0 != item.client_message_id || stored.1 != item.message_digest ||
        stored.2 != item.credential_identity || stored.3 != item.signature_public_key ||
        stored.4 != item.created_at || stored.5 != item.plaintext {
        return Err("mls_pending_validation_delivery_conflict".to_owned());
    }
    Ok(())
}

/// Load pending validation, validated-awaiting-ack, and rejected records.
/// Rejected items are included so the caller can stop rather than skip them.
pub fn load_pending_mls_validations(
    path: &str,
    key: &[u8; 32],
    conversation_id: &str,
    limit: usize,
) -> Result<Vec<SkyPendingMlsValidation>, String> {
    if !crate::key_package::valid_uuid(conversation_id) || limit == 0 || limit > 50 {
        return Err("mls_pending_validation_query_invalid".to_owned());
    }
    let connection = open_history_connection(path, key)?;
    let mut statement = connection.prepare(
        "SELECT delivery_id, client_message_id, message_digest, credential_identity, signature_public_key,
                created_at, plaintext, state, failure_code
         FROM sky_mls_pending_validation
         WHERE conversation_id = ?1
         ORDER BY created_at ASC, delivery_id ASC
         LIMIT ?2"
    ).map_err(|_| "mls_pending_validation_query_prepare_failed".to_owned())?;
    let rows = statement.query_map(params![conversation_id, limit as i64], |row| {
        Ok(SkyPendingMlsValidation {
            conversation_id: conversation_id.to_owned(),
            delivery_id: row.get(0)?,
            client_message_id: row.get(1)?,
            message_digest: row.get(2)?,
            credential_identity: row.get(3)?,
            signature_public_key: row.get(4)?,
            created_at: row.get(5)?,
            plaintext: row.get(6)?,
            state: row.get(7)?,
            failure_code: row.get(8)?,
        })
    }).map_err(|_| "mls_pending_validation_query_failed".to_owned())?;
    let mut result = Vec::new();
    for row in rows {
        let item = row.map_err(|_| "mls_pending_validation_row_invalid".to_owned())?;
        validate_pending_mls_validation(&item)?;
        result.push(item);
    }
    Ok(result)
}

/// Promote a pending message into visible history. The history insert and state
/// transition are committed together, making retries idempotent.
pub fn mark_pending_mls_validation_validated(
    path: &str,
    key: &[u8; 32],
    conversation_id: &str,
    delivery_id: &str,
    message_digest: &str,
    sender_public_id: &str,
) -> Result<(), String> {
    if !crate::key_package::valid_uuid(conversation_id) ||
        !crate::key_package::valid_uuid(delivery_id) ||
        !crate::key_package::valid_fingerprint(message_digest) ||
        sender_public_id.is_empty() || sender_public_id.len() > 64 {
        return Err("mls_pending_validation_transition_invalid".to_owned());
    }
    let connection = open_history_connection(path, key)?;
    connection.execute_batch("BEGIN IMMEDIATE")
        .map_err(|_| "mls_pending_validation_transaction_begin_failed".to_owned())?;
    let pending = connection.query_row(
        "SELECT client_message_id, message_digest, credential_identity, signature_public_key,
                created_at, plaintext, state
         FROM sky_mls_pending_validation
         WHERE conversation_id = ?1 AND delivery_id = ?2",
        params![conversation_id, delivery_id],
        |row| Ok((
            row.get::<_, String>(0)?, row.get::<_, String>(1)?,
            row.get::<_, Vec<u8>>(2)?, row.get::<_, Vec<u8>>(3)?,
            row.get::<_, i64>(4)?, row.get::<_, Vec<u8>>(5)?,
            row.get::<_, i64>(6)?,
        )),
    );
    let (client_message_id, stored_digest, credential_identity, signature_public_key, created_at, plaintext, state) = match pending {
        Ok(value) => value,
        Err(_) => {
            let _ = connection.execute_batch("ROLLBACK");
            return Err("mls_pending_validation_not_found".to_owned());
        }
    };
    if stored_digest != message_digest || !(state == 0 || state == 1) {
        let _ = connection.execute_batch("ROLLBACK");
        return Err("mls_pending_validation_transition_conflict".to_owned());
    }
    let identity: SkyPendingCredentialIdentity = match serde_json::from_slice(&credential_identity) {
        Ok(value) => value,
        Err(_) => {
            let _ = connection.execute_batch("ROLLBACK");
            return Err("mls_pending_validation_identity_invalid".to_owned());
        }
    };
    let expected_fingerprint = crate::key_package::encode_base64url_no_pad(
        &Sha256::digest(&signature_public_key),
    );
    if identity.version != 1 ||
        identity.account_public_id != sender_public_id ||
        !crate::key_package::valid_account_id(&identity.account_public_id) ||
        !crate::key_package::valid_uuid(&identity.device_id) ||
        !crate::key_package::valid_fingerprint(&identity.signing_key_fingerprint) ||
        signature_public_key.len() != 32 ||
        identity.signing_key_fingerprint != expected_fingerprint {
        let _ = connection.execute_batch("ROLLBACK");
        return Err("mls_pending_validation_sender_mismatch".to_owned());
    }

    let message = SkyStoredMessage {
        client_message_id,
        sender_public_id: sender_public_id.to_owned(),
        created_at,
        plaintext,
    };
    let save_result = save_conversation_message_on_connection(
        &connection, conversation_id, &message,
    );
    if let Err(error) = save_result {
        let _ = connection.execute_batch("ROLLBACK");
        return Err(error);
    }
    let updated = match connection.execute(
        "UPDATE sky_mls_pending_validation
         SET state = 1, failure_code = NULL
         WHERE conversation_id = ?1 AND delivery_id = ?2 AND message_digest = ?3 AND state = 0",
        params![conversation_id, delivery_id, message_digest],
    ) {
        Ok(changed) => changed,
        Err(_) => {
            let _ = connection.execute_batch("ROLLBACK");
            return Err("mls_pending_validation_transition_failed".to_owned());
        }
    };
    if state == 0 && updated != 1 {
        let _ = connection.execute_batch("ROLLBACK");
        return Err("mls_pending_validation_transition_conflict".to_owned());
    }
    if connection.execute_batch("COMMIT").is_err() {
        let _ = connection.execute_batch("ROLLBACK");
        return Err("mls_pending_validation_transaction_commit_failed".to_owned());
    }
    Ok(())
}

/// Record a credential rejection without acknowledging or exposing its plaintext.
pub fn reject_pending_mls_validation(
    path: &str,
    key: &[u8; 32],
    conversation_id: &str,
    delivery_id: &str,
    message_digest: &str,
    failure_code: &str,
) -> Result<(), String> {
    if !crate::key_package::valid_uuid(conversation_id) ||
        !crate::key_package::valid_uuid(delivery_id) ||
        !crate::key_package::valid_fingerprint(message_digest) ||
        failure_code.is_empty() || failure_code.len() > 64 ||
        !failure_code.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_') {
        return Err("mls_pending_validation_rejection_invalid".to_owned());
    }
    let connection = open_history_connection(path, key)?;
    let changed = connection.execute(
        "UPDATE sky_mls_pending_validation
         SET state = 2, failure_code = ?4
         WHERE conversation_id = ?1 AND delivery_id = ?2
           AND message_digest = ?3 AND state = 0",
        params![conversation_id, delivery_id, message_digest, failure_code],
    ).map_err(|_| "mls_pending_validation_rejection_failed".to_owned())?;
    if changed == 1 { return Ok(()); }
    let current: Option<(i64, Option<String>)> = connection.query_row(
        "SELECT state, failure_code FROM sky_mls_pending_validation
         WHERE conversation_id = ?1 AND delivery_id = ?2 AND message_digest = ?3",
        params![conversation_id, delivery_id, message_digest],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(|_| "mls_pending_validation_rejection_read_failed".to_owned())?;
    match current {
        Some((2, Some(code))) if code == failure_code => Ok(()),
        _ => Err("mls_pending_validation_rejection_conflict".to_owned()),
    }
}

/// Remove a validated row only after the transport acknowledgement succeeds.
/// Absence is idempotent, which is safe when acknowledgement/delete are retried.
pub fn delete_pending_mls_validation_after_ack(
    path: &str,
    key: &[u8; 32],
    conversation_id: &str,
    delivery_id: &str,
) -> Result<(), String> {
    if !crate::key_package::valid_uuid(conversation_id) ||
        !crate::key_package::valid_uuid(delivery_id) {
        return Err("mls_pending_validation_delete_invalid".to_owned());
    }
    let connection = open_history_connection(path, key)?;
    let changed = connection.execute(
        "DELETE FROM sky_mls_pending_validation
         WHERE conversation_id = ?1 AND delivery_id = ?2 AND state = 1",
        params![conversation_id, delivery_id],
    ).map_err(|_| "mls_pending_validation_delete_failed".to_owned())?;
    if changed == 1 { return Ok(()); }
    let exists: Option<i64> = connection.query_row(
        "SELECT state FROM sky_mls_pending_validation
         WHERE conversation_id = ?1 AND delivery_id = ?2",
        params![conversation_id, delivery_id],
        |row| row.get(0),
    ).optional().map_err(|_| "mls_pending_validation_delete_read_failed".to_owned())?;
    if exists.is_none() { Ok(()) } else { Err("mls_pending_validation_not_acknowledgeable".to_owned()) }
}

fn open_history_connection(path: &str, key: &[u8; 32]) -> Result<Connection, String> {
    if path.is_empty() || path.len() > 4096 || !Path::new(path).is_absolute() {
        return Err("mls_history_database_path_invalid".to_owned());
    }
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|_| "storage_existing_database_open_failed".to_owned())?;
    SkyMlsSqliteProvider::apply_key(&connection, key)?;
    SkyMlsSqliteProvider::validate_sqlcipher(&connection)?;
    let version: i64 = connection.query_row(
        "SELECT format_version FROM sky_mls_storage_meta WHERE id = 1",
        [], |row| row.get(0),
    ).map_err(|_| "storage_marker_missing_or_unreadable".to_owned())?;
    if version != SKY_STORAGE_FORMAT_VERSION {
        return Err("storage_format_version_unsupported".to_owned());
    }
    ensure_history_schema(&connection)?;
    Ok(connection)
}


fn save_conversation_message_on_connection(
    connection: &Connection,
    conversation_id: &str,
    message: &SkyStoredMessage,
) -> Result<(), String> {
    if !crate::key_package::valid_uuid(conversation_id)
        || !crate::key_package::valid_uuid(&message.client_message_id)
        || message.sender_public_id.is_empty()
        || message.sender_public_id.len() > 64
        || message.created_at < 0
        || message.plaintext.is_empty()
        || message.plaintext.len() > 64 * 1024
    {
        return Err("mls_history_message_invalid".to_owned());
    }
    connection.execute(
        "INSERT INTO sky_mls_conversation_messages
         (conversation_id, client_message_id, sender_public_id, created_at, plaintext)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(conversation_id, client_message_id) DO NOTHING",
        params![conversation_id, message.client_message_id, message.sender_public_id,
            message.created_at, message.plaintext],
    ).map_err(|_| "mls_history_message_save_failed".to_owned())?;
    let stored: (String, i64, Vec<u8>) = connection.query_row(
        "SELECT sender_public_id, created_at, plaintext
         FROM sky_mls_conversation_messages
         WHERE conversation_id = ?1 AND client_message_id = ?2",
        params![conversation_id, message.client_message_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).map_err(|_| "mls_history_message_read_failed".to_owned())?;
    if stored.0 != message.sender_public_id
        || stored.1 != message.created_at
        || stored.2 != message.plaintext
    {
        return Err("mls_history_message_id_conflict".to_owned());
    }
    Ok(())
}

/// Idempotently persist a successfully sent or decrypted message. Reusing an
/// ID for different authenticated content is a hard conflict, not an overwrite.
pub fn save_conversation_message(
    path: &str, key: &[u8; 32], conversation_id: &str, message: &SkyStoredMessage,
) -> Result<(), String> {
    if !crate::key_package::valid_uuid(conversation_id) {
        return Err("mls_conversation_id_invalid".to_owned());
    }
    let connection = open_history_connection(path, key)?;
    save_conversation_message_on_connection(&connection, conversation_id, message)
}

/// Load a bounded page of plaintext messages from SQLCipher in stable order.
pub fn load_conversation_messages(
    path: &str, key: &[u8; 32], conversation_id: &str, limit: usize,
) -> Result<Vec<SkyStoredMessage>, String> {
    if !crate::key_package::valid_uuid(conversation_id) || limit == 0 || limit > 500 {
        return Err("mls_history_query_invalid".to_owned());
    }
    let connection = open_history_connection(path, key)?;
    let exists: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sky_mls_conversation_messages'",
        [], |row| row.get(0),
    ).map_err(|_| "mls_history_schema_unreadable".to_owned())?;
    if exists == 0 { return Ok(Vec::new()); }
    let mut statement = connection.prepare(
        "SELECT client_message_id, sender_public_id, created_at, plaintext
         FROM sky_mls_conversation_messages
         WHERE conversation_id = ?1
         ORDER BY created_at ASC, client_message_id ASC LIMIT ?2"
    ).map_err(|_| "mls_history_query_prepare_failed".to_owned())?;
    let rows = statement.query_map(params![conversation_id, limit as i64], |row| {
        Ok(SkyStoredMessage {
            client_message_id: row.get(0)?,
            sender_public_id: row.get(1)?,
            created_at: row.get(2)?,
            plaintext: row.get(3)?,
        })
    }).map_err(|_| "mls_history_query_failed".to_owned())?;
    let mut messages = Vec::new();
    for row in rows {
        let message = row.map_err(|_| "mls_history_row_invalid".to_owned())?;
        if message.plaintext.is_empty() || message.plaintext.len() > 64 * 1024
            || !crate::key_package::valid_uuid(&message.client_message_id)
            || message.sender_public_id.is_empty() || message.sender_public_id.len() > 64
            || message.created_at < 0
        {
            return Err("mls_history_row_invalid".to_owned());
        }
        messages.push(message);
    }
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;
    use openmls_traits::crypto::OpenMlsCrypto;
    use openmls_basic_credential::SignatureKeyPair;
    use openmls_traits::signatures::Signer;
    use openmls::prelude::tls_codec::Serialize;
    use std::fs;
    use std::io::Read;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_TEST_DB: AtomicU64 = AtomicU64::new(0);
    const TEST_KEY: [u8; 32] = [0x42; 32];

    fn unique_test_db_path() -> PathBuf {
        let id = NEXT_TEST_DB.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "sky-native-mls-{}-{id}.db",
            std::process::id()
        ))
    }


    fn sample_pending_record() -> SkyPendingMlsValidation {
        let signature_public_key = vec![0x31; 32];
        let fingerprint = crate::key_package::encode_base64url_no_pad(
            &Sha256::digest(&signature_public_key),
        );
        let credential_identity = format!(
            r#"{{"version":1,"accountPublicId":"123456789","deviceId":"123e4567-e89b-42d3-a456-426614174012","signingKeyFingerprint":"{}"}}"#,
            fingerprint,
        ).into_bytes();
        SkyPendingMlsValidation {
            conversation_id: "123e4567-e89b-42d3-a456-426614174010".to_owned(),
            delivery_id: "123e4567-e89b-42d3-a456-426614174011".to_owned(),
            client_message_id: "123e4567-e89b-42d3-a456-426614174013".to_owned(),
            message_digest: "A".repeat(43),
            credential_identity,
            signature_public_key,
            created_at: 1_800_000_000_000,
            plaintext: b"Awaiting credential validation".to_vec(),
            state: 0,
            failure_code: None,
        }
    }

    #[test]
    fn pending_validation_is_idempotent_and_rejects_delivery_id_conflicts() {
        let path = unique_test_db_path();
        drop(SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize pending validation store"));
        let mut record = sample_pending_record();
        {
            let connection = open_history_connection(path.to_str().unwrap(), &TEST_KEY)
                .expect("open pending validation store");
            insert_pending_mls_validation_on_connection(&connection, &record)
                .expect("insert pending validation");
            insert_pending_mls_validation_on_connection(&connection, &record)
                .expect("identical retry must be idempotent");
        }
        let loaded = load_pending_mls_validations(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("reload pending validation");
        assert_eq!(loaded, vec![record.clone()]);

        record.plaintext = b"changed content under same delivery ID".to_vec();
        let connection = open_history_connection(path.to_str().unwrap(), &TEST_KEY)
            .expect("reopen pending validation store");
        assert_eq!(
            insert_pending_mls_validation_on_connection(&connection, &record).unwrap_err(),
            "mls_pending_validation_delivery_conflict",
        );
        drop(connection);
        fs::remove_file(path).expect("remove isolated pending validation database");
    }

    #[test]
    fn validated_pending_row_promotes_history_and_waits_for_ack() {
        let path = unique_test_db_path();
        drop(SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize pending validation store"));
        let record = sample_pending_record();
        {
            let connection = open_history_connection(path.to_str().unwrap(), &TEST_KEY)
                .expect("open pending validation store");
            insert_pending_mls_validation_on_connection(&connection, &record)
                .expect("insert pending validation");
        }
        mark_pending_mls_validation_validated(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id,
            &record.delivery_id, &record.message_digest, "123456789",
        ).expect("promote validated message");
        // Repeating after a lost response must be safe and must not duplicate history.
        mark_pending_mls_validation_validated(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id,
            &record.delivery_id, &record.message_digest, "123456789",
        ).expect("idempotently promote validated message");
        let pending = load_pending_mls_validations(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("load awaiting-ack row");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].state, 1);
        let history = load_conversation_messages(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("load visible history");
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].client_message_id, record.client_message_id);
        assert_eq!(history[0].sender_public_id, "123456789");
        assert_eq!(history[0].plaintext, record.plaintext);

        delete_pending_mls_validation_after_ack(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, &record.delivery_id,
        ).expect("remove only after acknowledgement");
        delete_pending_mls_validation_after_ack(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, &record.delivery_id,
        ).expect("repeat delete after lost local response");
        assert!(load_pending_mls_validations(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("confirm queue drained").is_empty());
        fs::remove_file(path).expect("remove isolated pending validation database");
    }

    #[test]
    fn pending_validation_cannot_promote_a_different_sender_than_its_signed_credential() {
        let path = unique_test_db_path();
        drop(SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize pending validation store"));
        let record = sample_pending_record();
        {
            let connection = open_history_connection(path.to_str().unwrap(), &TEST_KEY)
                .expect("open pending validation store");
            insert_pending_mls_validation_on_connection(&connection, &record)
                .expect("insert pending validation");
        }
        assert_eq!(
            mark_pending_mls_validation_validated(
                path.to_str().unwrap(), &TEST_KEY, &record.conversation_id,
                &record.delivery_id, &record.message_digest, "987654321",
            ).unwrap_err(),
            "mls_pending_validation_sender_mismatch",
        );
        assert!(load_conversation_messages(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("history must remain empty").is_empty());
        fs::remove_file(path).expect("remove isolated pending validation database");
    }

    #[test]
    fn rejected_pending_validation_stays_quarantined_and_cannot_be_acknowledged() {
        let path = unique_test_db_path();
        drop(SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize pending validation store"));
        let record = sample_pending_record();
        {
            let connection = open_history_connection(path.to_str().unwrap(), &TEST_KEY)
                .expect("open pending validation store");
            insert_pending_mls_validation_on_connection(&connection, &record)
                .expect("insert pending validation");
        }
        reject_pending_mls_validation(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id,
            &record.delivery_id, &record.message_digest, "credential_rejected",
        ).expect("quarantine rejected sender");
        reject_pending_mls_validation(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id,
            &record.delivery_id, &record.message_digest, "credential_rejected",
        ).expect("idempotent rejection");
        assert_eq!(
            mark_pending_mls_validation_validated(
                path.to_str().unwrap(), &TEST_KEY, &record.conversation_id,
                &record.delivery_id, &record.message_digest, "123456789",
            ).unwrap_err(),
            "mls_pending_validation_transition_conflict",
        );
        assert_eq!(
            delete_pending_mls_validation_after_ack(
                path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, &record.delivery_id,
            ).unwrap_err(),
            "mls_pending_validation_not_acknowledgeable",
        );
        let pending = load_pending_mls_validations(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("load quarantined row");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].state, 2);
        assert_eq!(pending[0].failure_code.as_deref(), Some("credential_rejected"));
        assert!(load_conversation_messages(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("history must not expose rejected plaintext").is_empty());
        fs::remove_file(path).expect("remove isolated pending validation database");
    }

    #[test]
    fn transactional_provider_commits_openmls_and_pending_validation_connection_writes_together() {
        let path = unique_test_db_path();
        drop(SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize transactional store"));
        let record = sample_pending_record();
        with_transactional_provider(
            path.to_str().unwrap(), &TEST_KEY,
            |_provider, connection| {
                insert_pending_mls_validation_on_connection(connection, &record)?;
                Ok(())
            },
        ).expect("commit transactional pending row");
        let loaded = load_pending_mls_validations(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("load committed pending row");
        assert_eq!(loaded, vec![record]);
        fs::remove_file(path).expect("remove isolated transactional database");
    }

    #[test]
    fn transactional_provider_rolls_back_pending_validation_writes_on_error() {
        let path = unique_test_db_path();
        drop(SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize transactional store"));
        let record = sample_pending_record();
        let result = with_transactional_provider(
            path.to_str().unwrap(), &TEST_KEY,
            |_provider, connection| {
                insert_pending_mls_validation_on_connection(connection, &record)?;
                Err::<(), String>("simulate interruption before transaction commit".to_owned())
            },
        );
        assert_eq!(
            result.unwrap_err(),
            "simulate interruption before transaction commit",
        );
        assert!(load_pending_mls_validations(
            path.to_str().unwrap(), &TEST_KEY, &record.conversation_id, 10,
        ).expect("load after transaction rollback").is_empty());
        fs::remove_file(path).expect("remove isolated transactional database");
    }

    #[test]
    fn native_signing_identity_is_stable_across_reopen() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize encrypted store");
        drop(provider);

        let (first_signer, first_public, created) =
            SkyMlsSqliteProvider::ensure_signing_identity(&path, &TEST_KEY, true)
                .expect("create persistent MLS signer");
        assert!(created);
        let message = b"SKY persistent MLS identity";
        let signature_before = first_signer.sign(message).expect("sign before reopen");
        drop(first_signer);

        let (restored_signer, restored_public, created_again) =
            SkyMlsSqliteProvider::ensure_signing_identity(&path, &TEST_KEY, false)
                .expect("restore existing MLS signer");
        assert!(!created_again);
        assert_eq!(restored_public, first_public);
        assert_eq!(
            restored_signer.sign(message).expect("sign after reopen"),
            signature_before
        );
        drop(restored_signer);
        fs::remove_file(path).expect("remove isolated test database");
    }

    #[test]
    fn native_signing_identity_does_not_regenerate_when_metadata_is_missing() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize encrypted store");
        drop(provider);
        let result = SkyMlsSqliteProvider::ensure_signing_identity(&path, &TEST_KEY, false);
        assert!(result.is_err());
        assert_eq!(result.err().unwrap(), "mls_signing_identity_metadata_missing");
        fs::remove_file(path).expect("remove isolated test database");
    }

    #[test]
    fn encrypted_database_reopens_with_same_key_and_rejects_wrong_key() {
        let path = unique_test_db_path();
        let initialized = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize a new encrypted database");
        assert!(initialized.crypto().supports(crate::sky_ciphersuite()).is_ok());
        drop(initialized);

        let mut header = [0u8; 16];
        fs::File::open(&path)
            .expect("open test database header")
            .read_exact(&mut header)
            .expect("read test database header");
        assert_ne!(&header, b"SQLite format 3\0");

        let reopened = SkyMlsSqliteProvider::open_existing_database(&path, &TEST_KEY)
            .expect("reopen encrypted database with same key");
        assert!(reopened.crypto().supports(crate::sky_ciphersuite()).is_ok());
        drop(reopened);

        let wrong_key = [0x24; 32];
        assert!(SkyMlsSqliteProvider::open_existing_database(&path, &wrong_key).is_err());
        fs::remove_file(path).expect("remove only this test's database file");
    }

    #[test]
    fn openmls_signature_key_persists_across_sqlcipher_reopen() {
        let path = unique_test_db_path();
        let signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("generate OpenMLS test signing key");
        let public_key = signer.to_public_vec();
        let signature_scheme = signer.signature_scheme();
        let message = b"SKY OpenMLS SQLCipher persistence roundtrip";
        let signature_before = signer.sign(message).expect("sign before persistence");

        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize encrypted OpenMLS storage");
        signer
            .store(provider.storage())
            .expect("persist OpenMLS signature key pair");
        drop(provider);

        let reopened = SkyMlsSqliteProvider::open_existing_database(&path, &TEST_KEY)
            .expect("reopen encrypted OpenMLS storage");
        let restored = SignatureKeyPair::read(
            reopened.storage(),
            &public_key,
            signature_scheme,
        )
        .expect("load persisted OpenMLS signature key pair");
        let signature_after = restored
            .sign(message)
            .expect("sign after persistence restore");

        assert_eq!(restored.to_public_vec(), public_key);
        assert_eq!(signature_after, signature_before);
        drop(reopened);
        fs::remove_file(path).expect("remove only this test's database file");
    }

    #[test]
    fn openmls_group_state_persists_across_sqlcipher_reopen() {
        use openmls::prelude::{
            BasicCredential, CredentialWithKey, MlsGroup, MlsGroupCreateConfig,
        };

        let path = unique_test_db_path();
        let signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("generate OpenMLS group signing key");
        let public_key = signer.to_public_vec();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize encrypted OpenMLS group storage");
        signer
            .store(provider.storage())
            .expect("persist OpenMLS group signing key");

        let credential = BasicCredential::new(b"SKY MLS persistence test".to_vec());
        let credential_with_key = CredentialWithKey {
            credential: credential.into(),
            signature_key: public_key.clone().into(),
        };
        let config = MlsGroupCreateConfig::builder()
            .ciphersuite(crate::sky_ciphersuite())
            .use_ratchet_tree_extension(true)
            .build();
        let group = MlsGroup::new(&provider, &signer, &config, credential_with_key)
            .expect("create and persist OpenMLS group");

        let group_id = group.group_id().clone();
        let epoch_before = group.epoch();
        let tree_before = group.export_ratchet_tree();
        let exporter_before = group
            .export_secret(provider.crypto(), "SKY persistence test", b"group-state", 32)
            .expect("export test-only group secret before reopen");

        drop(group);
        drop(provider);

        let reopened = SkyMlsSqliteProvider::open_existing_database(&path, &TEST_KEY)
            .expect("reopen encrypted OpenMLS group storage");
        let restored = MlsGroup::load(reopened.storage(), &group_id)
            .expect("load persisted OpenMLS group")
            .expect("persisted OpenMLS group must exist");
        let exporter_after = restored
            .export_secret(reopened.crypto(), "SKY persistence test", b"group-state", 32)
            .expect("export test-only group secret after restore");

        assert_eq!(restored.group_id(), &group_id);
        assert_eq!(restored.epoch(), epoch_before);
        assert_eq!(restored.export_ratchet_tree(), tree_before);
        assert_eq!(exporter_after, exporter_before);

        drop(restored);
        drop(reopened);
        fs::remove_file(path).expect("remove only this test's database file");
    }

    #[test]
    fn openmls_application_message_roundtrips_between_two_isolated_members() {
        use openmls::prelude::{
            BasicCredential, CredentialWithKey, KeyPackage, MlsGroup, MlsGroupCreateConfig,
            MlsGroupJoinConfig, MlsMessageBodyIn, MlsMessageIn, ProcessedMessageContent,
            StagedWelcome,
        };
        use openmls::prelude::tls_codec::{Deserialize, Serialize};

        let alice_path = unique_test_db_path();
        let bob_path = unique_test_db_path();
        let alice_provider = SkyMlsSqliteProvider::initialize_new_database(&alice_path, &TEST_KEY)
            .expect("initialize isolated Alice SQLCipher store");
        let bob_provider = SkyMlsSqliteProvider::initialize_new_database(&bob_path, &TEST_KEY)
            .expect("initialize isolated Bob SQLCipher store");

        let alice_signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("create ephemeral Alice test signer");
        let bob_signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("create ephemeral Bob test signer");
        let alice_public = alice_signer.to_public_vec();
        let bob_public = bob_signer.to_public_vec();

        let bob_credential = BasicCredential::new(b"SKY isolated Bob".to_vec());
        let bob_credential_with_key = CredentialWithKey {
            credential: bob_credential.into(),
            signature_key: bob_public.into(),
        };
        let bob_key_package = KeyPackage::builder()
            .build(
                crate::sky_ciphersuite(),
                &bob_provider,
                &bob_signer,
                bob_credential_with_key,
            )
            .expect("build Bob's isolated test KeyPackage");

        let alice_credential = BasicCredential::new(b"SKY isolated Alice".to_vec());
        let alice_credential_with_key = CredentialWithKey {
            credential: alice_credential.into(),
            signature_key: alice_public.into(),
        };
        let group_config = MlsGroupCreateConfig::builder()
            .ciphersuite(crate::sky_ciphersuite())
            .use_ratchet_tree_extension(true)
            .build();
        let mut alice_group = MlsGroup::new(
            &alice_provider,
            &alice_signer,
            &group_config,
            alice_credential_with_key,
        )
        .expect("create isolated Alice MLS group");

        let (_commit, welcome_out, _group_info) = alice_group
            .add_members(
                &alice_provider,
                &alice_signer,
                std::slice::from_ref(bob_key_package.key_package()),
            )
            .expect("add isolated Bob to test group");
        alice_group
            .merge_pending_commit(&alice_provider)
            .expect("merge Alice's test membership commit");

        let welcome_bytes = welcome_out
            .tls_serialize_detached()
            .expect("serialize isolated Welcome");
        let mut welcome_input = welcome_bytes.as_slice();
        let welcome_message = MlsMessageIn::tls_deserialize(&mut welcome_input)
            .expect("deserialize isolated Welcome");
        assert!(welcome_input.is_empty(), "Welcome must have no trailing bytes");
        let welcome = match welcome_message.extract() {
            MlsMessageBodyIn::Welcome(welcome) => welcome,
            _ => panic!("expected an MLS Welcome"),
        };
        let staged = StagedWelcome::new_from_welcome(
            &bob_provider,
            &MlsGroupJoinConfig::default(),
            welcome,
            None,
        )
        .expect("stage isolated Bob Welcome");
        let bob_group = staged
            .into_group(&bob_provider)
            .expect("join isolated Bob to MLS group");

        // Simulate process death: close both encrypted stores, reopen them,
        // and restore each MLS group solely from persisted SQLCipher state.
        let group_id = alice_group.group_id().clone();
        assert_eq!(bob_group.group_id(), &group_id);
        drop(bob_group);
        drop(alice_group);
        drop(alice_provider);
        drop(bob_provider);

        let alice_provider = SkyMlsSqliteProvider::open_existing_database(&alice_path, &TEST_KEY)
            .expect("reopen isolated Alice SQLCipher store");
        let bob_provider = SkyMlsSqliteProvider::open_existing_database(&bob_path, &TEST_KEY)
            .expect("reopen isolated Bob SQLCipher store");
        let mut alice_group = MlsGroup::load(alice_provider.storage(), &group_id)
            .expect("load Alice MLS group after restart")
            .expect("Alice group must persist in SQLCipher");
        let mut bob_group = MlsGroup::load(bob_provider.storage(), &group_id)
            .expect("load Bob MLS group after restart")
            .expect("Bob group must persist in SQLCipher");

        let plaintext = b"SKY native MLS application-message roundtrip";
        let encrypted = alice_group
            .create_message(&alice_provider, &alice_signer, plaintext)
            .expect("encrypt isolated MLS application message");
        let encrypted_bytes = encrypted
            .tls_serialize_detached()
            .expect("serialize encrypted MLS application message");
        assert_ne!(encrypted_bytes, plaintext);

        let mut message_input = encrypted_bytes.as_slice();
        let message = MlsMessageIn::tls_deserialize(&mut message_input)
            .expect("deserialize encrypted MLS application message");
        assert!(message_input.is_empty(), "application message must have no trailing bytes");
        let protocol_message = message
            .try_into_protocol_message()
            .expect("extract MLS protocol message");
        let processed = bob_group
            .process_message(&bob_provider, protocol_message)
            .expect("authenticate and decrypt MLS application message");
        let recovered = match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(application) => application.into_bytes(),
            _ => panic!("expected an MLS application message"),
        };
        assert_eq!(recovered, plaintext);

        // A replay of the exact same authenticated application message must fail.
        let mut replay_input = encrypted_bytes.as_slice();
        let replay_message = MlsMessageIn::tls_deserialize(&mut replay_input)
            .expect("deserialize replay candidate");
        let replay_protocol = replay_message
            .try_into_protocol_message()
            .expect("extract replay candidate");
        assert!(
            bob_group.process_message(&bob_provider, replay_protocol).is_err(),
            "the same MLS application message must not be accepted twice"
        );

        // A modified ciphertext must never yield application plaintext.
        let mut tampered_bytes = encrypted_bytes.clone();
        let last = tampered_bytes.len() - 1;
        tampered_bytes[last] ^= 0x01;
        let mut tampered_input = tampered_bytes.as_slice();
        let tampered_result = MlsMessageIn::tls_deserialize(&mut tampered_input)
            .map_err(|_| "tampered MLS message failed TLS decoding".to_owned())
            .and_then(|message| {
                message.try_into_protocol_message()
                    .map_err(|_| "tampered MLS message was not a protocol message".to_owned())
            })
            .and_then(|message| {
                bob_group.process_message(&bob_provider, message)
                    .map(|_| ())
                    .map_err(|_| "tampered MLS message authentication failed".to_owned())
            });
        assert!(tampered_result.is_err(), "modified ciphertext must be rejected");
        tampered_bytes.zeroize();

        drop(bob_group);
        drop(alice_group);
        drop(alice_provider);
        drop(bob_provider);
        fs::remove_file(alice_path).expect("remove only isolated Alice test database");
        fs::remove_file(bob_path).expect("remove only isolated Bob test database");
    }


    #[test]
    fn conversation_message_history_is_encrypted_idempotent_and_conflict_safe() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize isolated message-history database");
        drop(provider);
        let conversation = "123e4567-e89b-42d3-a456-426614174000";
        let message = SkyStoredMessage {
            client_message_id: "223e4567-e89b-42d3-a456-426614174000".to_owned(),
            sender_public_id: "123456789".to_owned(),
            created_at: 1_800_000_000_000,
            plaintext: b"only inside SQLCipher".to_vec(),
        };
        save_conversation_message(path.to_str().unwrap(), &TEST_KEY, conversation, &message)
            .expect("save authenticated message");
        save_conversation_message(path.to_str().unwrap(), &TEST_KEY, conversation, &message)
            .expect("identical retry is idempotent");
        let loaded = load_conversation_messages(path.to_str().unwrap(), &TEST_KEY, conversation, 50)
            .expect("load saved history");
        assert_eq!(loaded, vec![message.clone()]);
        let mut conflict = message.clone();
        conflict.plaintext = b"different content under same ID".to_vec();
        assert_eq!(
            save_conversation_message(path.to_str().unwrap(), &TEST_KEY, conversation, &conflict)
                .unwrap_err(),
            "mls_history_message_id_conflict"
        );
        assert_eq!(
            load_conversation_messages(path.to_str().unwrap(), &TEST_KEY, conversation, 50)
                .expect("history unchanged after conflict"),
            vec![message]
        );
        let mut wrong_key = [0x19; 32];
        assert!(open_history_connection(path.to_str().unwrap(), &wrong_key).is_err());
        wrong_key.zeroize();
        fs::remove_file(path).expect("remove only isolated history database");
    }

    #[test]
    fn conversation_message_history_rejects_unbounded_queries_and_payloads() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize isolated history database");
        drop(provider);
        let conversation = "123e4567-e89b-42d3-a456-426614174000";
        assert!(load_conversation_messages(path.to_str().unwrap(), &TEST_KEY, conversation, 501).is_err());
        let invalid = SkyStoredMessage {
            client_message_id: "223e4567-e89b-42d3-a456-426614174000".to_owned(),
            sender_public_id: "123456789".to_owned(),
            created_at: 1,
            plaintext: vec![0x41; 64 * 1024 + 1],
        };
        assert!(save_conversation_message(path.to_str().unwrap(), &TEST_KEY, conversation, &invalid).is_err());
        fs::remove_file(path).expect("remove only isolated history database");
    }

    #[test]
    fn existing_open_does_not_create_missing_database() {
        let path = unique_test_db_path();
        let result = SkyMlsSqliteProvider::open_existing_database(&path, &TEST_KEY);
        assert!(result.is_err());
        assert!(!path.exists());
    }

    #[test]
    fn new_database_creation_refuses_existing_file() {
        let path = unique_test_db_path();
        fs::write(&path, b"preserve-existing-test-file").expect("create sentinel file");
        let result = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY);
        assert!(result.is_err());
        assert_eq!(
            fs::read(&path).expect("read preserved sentinel"),
            b"preserve-existing-test-file"
        );
        fs::remove_file(path).expect("remove only this test's sentinel file");
    }
    #[test]
    fn conversation_group_mapping_is_persisted_and_never_silently_replaced() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize isolated mapping database");
        drop(provider);
        let group = openmls::prelude::GroupId::from_slice(b"sky-test-group");
        let group_bytes = group.tls_serialize_detached().expect("serialize test GroupId");
        let conversation = "123e4567-e89b-42d3-a456-426614174000";
        assert_eq!(
            load_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation)
                .expect("load missing mapping"),
            None,
        );
        save_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation, &group_bytes)
            .expect("save mapping");
        assert_eq!(
            load_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation)
                .expect("reload mapping"),
            Some(group_bytes.clone()),
        );
        let other_group = openmls::prelude::GroupId::from_slice(b"other-group")
            .tls_serialize_detached().expect("serialize other GroupId");
        assert_eq!(
            save_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation, &other_group)
                .unwrap_err(),
            "mls_conversation_group_mapping_conflict",
        );
        assert_eq!(
            load_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation)
                .expect("mapping remains unchanged"),
            Some(group_bytes),
        );
        fs::remove_file(path).expect("remove only isolated mapping database");
    }


}

    if path.is_empty() || path.len() > 4096 || !Path::new(path).is_absolute() {
        return Err("mls_history_database_path_invalid".to_owned());
    }
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|_| "storage_existing_database_open_failed".to_owned())?;
    SkyMlsSqliteProvider::apply_key(&connection, key)?;
    SkyMlsSqliteProvider::validate_sqlcipher(&connection)?;
    let version: i64 = connection.query_row(
        "SELECT format_version FROM sky_mls_storage_meta WHERE id = 1",
        [], |row| row.get(0),
    ).map_err(|_| "storage_marker_missing_or_unreadable".to_owned())?;
    if version != SKY_STORAGE_FORMAT_VERSION {
        return Err("storage_format_version_unsupported".to_owned());
    }
    ensure_history_schema(&connection)?;
    Ok(connection)
}

/// Idempotently persist a successfully sent or decrypted message. Reusing an
/// ID for different authenticated content is a hard conflict, not an overwrite.
pub fn save_conversation_message(
    path: &str, key: &[u8; 32], conversation_id: &str, message: &SkyStoredMessage,
) -> Result<(), String> {
    if !crate::key_package::valid_uuid(conversation_id)
        || !crate::key_package::valid_uuid(&message.client_message_id)
        || message.sender_public_id.is_empty()
        || message.sender_public_id.len() > 64
        || message.created_at < 0
        || message.plaintext.is_empty()
        || message.plaintext.len() > 64 * 1024
    {
        return Err("mls_history_message_invalid".to_owned());
    }
    let connection = open_history_connection(path, key)?;
    connection.execute(
        "INSERT INTO sky_mls_conversation_messages
         (conversation_id, client_message_id, sender_public_id, created_at, plaintext)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(conversation_id, client_message_id) DO NOTHING",
        params![conversation_id, message.client_message_id, message.sender_public_id,
            message.created_at, message.plaintext],
    ).map_err(|_| "mls_history_message_save_failed".to_owned())?;
    let stored: (String, i64, Vec<u8>) = connection.query_row(
        "SELECT sender_public_id, created_at, plaintext
         FROM sky_mls_conversation_messages
         WHERE conversation_id = ?1 AND client_message_id = ?2",
        params![conversation_id, message.client_message_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).map_err(|_| "mls_history_message_read_failed".to_owned())?;
    if stored.0 != message.sender_public_id
        || stored.1 != message.created_at
        || stored.2 != message.plaintext
    {
        return Err("mls_history_message_id_conflict".to_owned());
    }
    Ok(())
}

/// Load a bounded page of plaintext messages from SQLCipher in stable order.
pub fn load_conversation_messages(
    path: &str, key: &[u8; 32], conversation_id: &str, limit: usize,
) -> Result<Vec<SkyStoredMessage>, String> {
    if !crate::key_package::valid_uuid(conversation_id) || limit == 0 || limit > 500 {
        return Err("mls_history_query_invalid".to_owned());
    }
    let connection = open_history_connection(path, key)?;
    let exists: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sky_mls_conversation_messages'",
        [], |row| row.get(0),
    ).map_err(|_| "mls_history_schema_unreadable".to_owned())?;
    if exists == 0 { return Ok(Vec::new()); }
    let mut statement = connection.prepare(
        "SELECT client_message_id, sender_public_id, created_at, plaintext
         FROM sky_mls_conversation_messages
         WHERE conversation_id = ?1
         ORDER BY created_at ASC, client_message_id ASC LIMIT ?2"
    ).map_err(|_| "mls_history_query_prepare_failed".to_owned())?;
    let rows = statement.query_map(params![conversation_id, limit as i64], |row| {
        Ok(SkyStoredMessage {
            client_message_id: row.get(0)?,
            sender_public_id: row.get(1)?,
            created_at: row.get(2)?,
            plaintext: row.get(3)?,
        })
    }).map_err(|_| "mls_history_query_failed".to_owned())?;
    let mut messages = Vec::new();
    for row in rows {
        let message = row.map_err(|_| "mls_history_row_invalid".to_owned())?;
        if message.plaintext.is_empty() || message.plaintext.len() > 64 * 1024
            || !crate::key_package::valid_uuid(&message.client_message_id)
            || message.sender_public_id.is_empty() || message.sender_public_id.len() > 64
            || message.created_at < 0
        {
            return Err("mls_history_row_invalid".to_owned());
        }
        messages.push(message);
    }
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;
    use openmls_traits::crypto::OpenMlsCrypto;
    use openmls_basic_credential::SignatureKeyPair;
    use openmls_traits::signatures::Signer;
    use openmls::prelude::tls_codec::Serialize;
    use std::fs;
    use std::io::Read;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_TEST_DB: AtomicU64 = AtomicU64::new(0);
    const TEST_KEY: [u8; 32] = [0x42; 32];

    fn unique_test_db_path() -> PathBuf {
        let id = NEXT_TEST_DB.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "sky-native-mls-{}-{id}.db",
            std::process::id()
        ))
    }

    #[test]
    fn native_signing_identity_is_stable_across_reopen() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize encrypted store");
        drop(provider);

        let (first_signer, first_public, created) =
            SkyMlsSqliteProvider::ensure_signing_identity(&path, &TEST_KEY, true)
                .expect("create persistent MLS signer");
        assert!(created);
        let message = b"SKY persistent MLS identity";
        let signature_before = first_signer.sign(message).expect("sign before reopen");
        drop(first_signer);

        let (restored_signer, restored_public, created_again) =
            SkyMlsSqliteProvider::ensure_signing_identity(&path, &TEST_KEY, false)
                .expect("restore existing MLS signer");
        assert!(!created_again);
        assert_eq!(restored_public, first_public);
        assert_eq!(
            restored_signer.sign(message).expect("sign after reopen"),
            signature_before
        );
        drop(restored_signer);
        fs::remove_file(path).expect("remove isolated test database");
    }

    #[test]
    fn native_signing_identity_does_not_regenerate_when_metadata_is_missing() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize encrypted store");
        drop(provider);
        let result = SkyMlsSqliteProvider::ensure_signing_identity(&path, &TEST_KEY, false);
        assert!(result.is_err());
        assert_eq!(result.err().unwrap(), "mls_signing_identity_metadata_missing");
        fs::remove_file(path).expect("remove isolated test database");
    }

    #[test]
    fn encrypted_database_reopens_with_same_key_and_rejects_wrong_key() {
        let path = unique_test_db_path();
        let initialized = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize a new encrypted database");
        assert!(initialized.crypto().supports(crate::sky_ciphersuite()).is_ok());
        drop(initialized);

        let mut header = [0u8; 16];
        fs::File::open(&path)
            .expect("open test database header")
            .read_exact(&mut header)
            .expect("read test database header");
        assert_ne!(&header, b"SQLite format 3\0");

        let reopened = SkyMlsSqliteProvider::open_existing_database(&path, &TEST_KEY)
            .expect("reopen encrypted database with same key");
        assert!(reopened.crypto().supports(crate::sky_ciphersuite()).is_ok());
        drop(reopened);

        let wrong_key = [0x24; 32];
        assert!(SkyMlsSqliteProvider::open_existing_database(&path, &wrong_key).is_err());
        fs::remove_file(path).expect("remove only this test's database file");
    }

    #[test]
    fn openmls_signature_key_persists_across_sqlcipher_reopen() {
        let path = unique_test_db_path();
        let signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("generate OpenMLS test signing key");
        let public_key = signer.to_public_vec();
        let signature_scheme = signer.signature_scheme();
        let message = b"SKY OpenMLS SQLCipher persistence roundtrip";
        let signature_before = signer.sign(message).expect("sign before persistence");

        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize encrypted OpenMLS storage");
        signer
            .store(provider.storage())
            .expect("persist OpenMLS signature key pair");
        drop(provider);

        let reopened = SkyMlsSqliteProvider::open_existing_database(&path, &TEST_KEY)
            .expect("reopen encrypted OpenMLS storage");
        let restored = SignatureKeyPair::read(
            reopened.storage(),
            &public_key,
            signature_scheme,
        )
        .expect("load persisted OpenMLS signature key pair");
        let signature_after = restored
            .sign(message)
            .expect("sign after persistence restore");

        assert_eq!(restored.to_public_vec(), public_key);
        assert_eq!(signature_after, signature_before);
        drop(reopened);
        fs::remove_file(path).expect("remove only this test's database file");
    }

    #[test]
    fn openmls_group_state_persists_across_sqlcipher_reopen() {
        use openmls::prelude::{
            BasicCredential, CredentialWithKey, MlsGroup, MlsGroupCreateConfig,
        };

        let path = unique_test_db_path();
        let signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("generate OpenMLS group signing key");
        let public_key = signer.to_public_vec();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize encrypted OpenMLS group storage");
        signer
            .store(provider.storage())
            .expect("persist OpenMLS group signing key");

        let credential = BasicCredential::new(b"SKY MLS persistence test".to_vec());
        let credential_with_key = CredentialWithKey {
            credential: credential.into(),
            signature_key: public_key.clone().into(),
        };
        let config = MlsGroupCreateConfig::builder()
            .ciphersuite(crate::sky_ciphersuite())
            .use_ratchet_tree_extension(true)
            .build();
        let group = MlsGroup::new(&provider, &signer, &config, credential_with_key)
            .expect("create and persist OpenMLS group");

        let group_id = group.group_id().clone();
        let epoch_before = group.epoch();
        let tree_before = group.export_ratchet_tree();
        let exporter_before = group
            .export_secret(provider.crypto(), "SKY persistence test", b"group-state", 32)
            .expect("export test-only group secret before reopen");

        drop(group);
        drop(provider);

        let reopened = SkyMlsSqliteProvider::open_existing_database(&path, &TEST_KEY)
            .expect("reopen encrypted OpenMLS group storage");
        let restored = MlsGroup::load(reopened.storage(), &group_id)
            .expect("load persisted OpenMLS group")
            .expect("persisted OpenMLS group must exist");
        let exporter_after = restored
            .export_secret(reopened.crypto(), "SKY persistence test", b"group-state", 32)
            .expect("export test-only group secret after restore");

        assert_eq!(restored.group_id(), &group_id);
        assert_eq!(restored.epoch(), epoch_before);
        assert_eq!(restored.export_ratchet_tree(), tree_before);
        assert_eq!(exporter_after, exporter_before);

        drop(restored);
        drop(reopened);
        fs::remove_file(path).expect("remove only this test's database file");
    }

    #[test]
    fn openmls_application_message_roundtrips_between_two_isolated_members() {
        use openmls::prelude::{
            BasicCredential, CredentialWithKey, KeyPackage, MlsGroup, MlsGroupCreateConfig,
            MlsGroupJoinConfig, MlsMessageBodyIn, MlsMessageIn, ProcessedMessageContent,
            StagedWelcome,
        };
        use openmls::prelude::tls_codec::{Deserialize, Serialize};

        let alice_path = unique_test_db_path();
        let bob_path = unique_test_db_path();
        let alice_provider = SkyMlsSqliteProvider::initialize_new_database(&alice_path, &TEST_KEY)
            .expect("initialize isolated Alice SQLCipher store");
        let bob_provider = SkyMlsSqliteProvider::initialize_new_database(&bob_path, &TEST_KEY)
            .expect("initialize isolated Bob SQLCipher store");

        let alice_signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("create ephemeral Alice test signer");
        let bob_signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("create ephemeral Bob test signer");
        let alice_public = alice_signer.to_public_vec();
        let bob_public = bob_signer.to_public_vec();

        let bob_credential = BasicCredential::new(b"SKY isolated Bob".to_vec());
        let bob_credential_with_key = CredentialWithKey {
            credential: bob_credential.into(),
            signature_key: bob_public.into(),
        };
        let bob_key_package = KeyPackage::builder()
            .build(
                crate::sky_ciphersuite(),
                &bob_provider,
                &bob_signer,
                bob_credential_with_key,
            )
            .expect("build Bob's isolated test KeyPackage");

        let alice_credential = BasicCredential::new(b"SKY isolated Alice".to_vec());
        let alice_credential_with_key = CredentialWithKey {
            credential: alice_credential.into(),
            signature_key: alice_public.into(),
        };
        let group_config = MlsGroupCreateConfig::builder()
            .ciphersuite(crate::sky_ciphersuite())
            .use_ratchet_tree_extension(true)
            .build();
        let mut alice_group = MlsGroup::new(
            &alice_provider,
            &alice_signer,
            &group_config,
            alice_credential_with_key,
        )
        .expect("create isolated Alice MLS group");

        let (_commit, welcome_out, _group_info) = alice_group
            .add_members(
                &alice_provider,
                &alice_signer,
                std::slice::from_ref(bob_key_package.key_package()),
            )
            .expect("add isolated Bob to test group");
        alice_group
            .merge_pending_commit(&alice_provider)
            .expect("merge Alice's test membership commit");

        let welcome_bytes = welcome_out
            .tls_serialize_detached()
            .expect("serialize isolated Welcome");
        let mut welcome_input = welcome_bytes.as_slice();
        let welcome_message = MlsMessageIn::tls_deserialize(&mut welcome_input)
            .expect("deserialize isolated Welcome");
        assert!(welcome_input.is_empty(), "Welcome must have no trailing bytes");
        let welcome = match welcome_message.extract() {
            MlsMessageBodyIn::Welcome(welcome) => welcome,
            _ => panic!("expected an MLS Welcome"),
        };
        let staged = StagedWelcome::new_from_welcome(
            &bob_provider,
            &MlsGroupJoinConfig::default(),
            welcome,
            None,
        )
        .expect("stage isolated Bob Welcome");
        let bob_group = staged
            .into_group(&bob_provider)
            .expect("join isolated Bob to MLS group");

        // Simulate process death: close both encrypted stores, reopen them,
        // and restore each MLS group solely from persisted SQLCipher state.
        let group_id = alice_group.group_id().clone();
        assert_eq!(bob_group.group_id(), &group_id);
        drop(bob_group);
        drop(alice_group);
        drop(alice_provider);
        drop(bob_provider);

        let alice_provider = SkyMlsSqliteProvider::open_existing_database(&alice_path, &TEST_KEY)
            .expect("reopen isolated Alice SQLCipher store");
        let bob_provider = SkyMlsSqliteProvider::open_existing_database(&bob_path, &TEST_KEY)
            .expect("reopen isolated Bob SQLCipher store");
        let mut alice_group = MlsGroup::load(alice_provider.storage(), &group_id)
            .expect("load Alice MLS group after restart")
            .expect("Alice group must persist in SQLCipher");
        let mut bob_group = MlsGroup::load(bob_provider.storage(), &group_id)
            .expect("load Bob MLS group after restart")
            .expect("Bob group must persist in SQLCipher");

        let plaintext = b"SKY native MLS application-message roundtrip";
        let encrypted = alice_group
            .create_message(&alice_provider, &alice_signer, plaintext)
            .expect("encrypt isolated MLS application message");
        let encrypted_bytes = encrypted
            .tls_serialize_detached()
            .expect("serialize encrypted MLS application message");
        assert_ne!(encrypted_bytes, plaintext);

        let mut message_input = encrypted_bytes.as_slice();
        let message = MlsMessageIn::tls_deserialize(&mut message_input)
            .expect("deserialize encrypted MLS application message");
        assert!(message_input.is_empty(), "application message must have no trailing bytes");
        let protocol_message = message
            .try_into_protocol_message()
            .expect("extract MLS protocol message");
        let processed = bob_group
            .process_message(&bob_provider, protocol_message)
            .expect("authenticate and decrypt MLS application message");
        let recovered = match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(application) => application.into_bytes(),
            _ => panic!("expected an MLS application message"),
        };
        assert_eq!(recovered, plaintext);

        // A replay of the exact same authenticated application message must fail.
        let mut replay_input = encrypted_bytes.as_slice();
        let replay_message = MlsMessageIn::tls_deserialize(&mut replay_input)
            .expect("deserialize replay candidate");
        let replay_protocol = replay_message
            .try_into_protocol_message()
            .expect("extract replay candidate");
        assert!(
            bob_group.process_message(&bob_provider, replay_protocol).is_err(),
            "the same MLS application message must not be accepted twice"
        );

        // A modified ciphertext must never yield application plaintext.
        let mut tampered_bytes = encrypted_bytes.clone();
        let last = tampered_bytes.len() - 1;
        tampered_bytes[last] ^= 0x01;
        let mut tampered_input = tampered_bytes.as_slice();
        let tampered_result = MlsMessageIn::tls_deserialize(&mut tampered_input)
            .map_err(|_| "tampered MLS message failed TLS decoding".to_owned())
            .and_then(|message| {
                message.try_into_protocol_message()
                    .map_err(|_| "tampered MLS message was not a protocol message".to_owned())
            })
            .and_then(|message| {
                bob_group.process_message(&bob_provider, message)
                    .map(|_| ())
                    .map_err(|_| "tampered MLS message authentication failed".to_owned())
            });
        assert!(tampered_result.is_err(), "modified ciphertext must be rejected");
        tampered_bytes.zeroize();

        drop(bob_group);
        drop(alice_group);
        drop(alice_provider);
        drop(bob_provider);
        fs::remove_file(alice_path).expect("remove only isolated Alice test database");
        fs::remove_file(bob_path).expect("remove only isolated Bob test database");
    }


    #[test]
    fn conversation_message_history_is_encrypted_idempotent_and_conflict_safe() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize isolated message-history database");
        drop(provider);
        let conversation = "123e4567-e89b-42d3-a456-426614174000";
        let message = SkyStoredMessage {
            client_message_id: "223e4567-e89b-42d3-a456-426614174000".to_owned(),
            sender_public_id: "123456789".to_owned(),
            created_at: 1_800_000_000_000,
            plaintext: b"only inside SQLCipher".to_vec(),
        };
        save_conversation_message(path.to_str().unwrap(), &TEST_KEY, conversation, &message)
            .expect("save authenticated message");
        save_conversation_message(path.to_str().unwrap(), &TEST_KEY, conversation, &message)
            .expect("identical retry is idempotent");
        let loaded = load_conversation_messages(path.to_str().unwrap(), &TEST_KEY, conversation, 50)
            .expect("load saved history");
        assert_eq!(loaded, vec![message.clone()]);
        let mut conflict = message.clone();
        conflict.plaintext = b"different content under same ID".to_vec();
        assert_eq!(
            save_conversation_message(path.to_str().unwrap(), &TEST_KEY, conversation, &conflict)
                .unwrap_err(),
            "mls_history_message_id_conflict"
        );
        assert_eq!(
            load_conversation_messages(path.to_str().unwrap(), &TEST_KEY, conversation, 50)
                .expect("history unchanged after conflict"),
            vec![message]
        );
        let mut wrong_key = [0x19; 32];
        assert!(open_history_connection(path.to_str().unwrap(), &wrong_key).is_err());
        wrong_key.zeroize();
        fs::remove_file(path).expect("remove only isolated history database");
    }

    #[test]
    fn conversation_message_history_rejects_unbounded_queries_and_payloads() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize isolated history database");
        drop(provider);
        let conversation = "123e4567-e89b-42d3-a456-426614174000";
        assert!(load_conversation_messages(path.to_str().unwrap(), &TEST_KEY, conversation, 501).is_err());
        let invalid = SkyStoredMessage {
            client_message_id: "223e4567-e89b-42d3-a456-426614174000".to_owned(),
            sender_public_id: "123456789".to_owned(),
            created_at: 1,
            plaintext: vec![0x41; 64 * 1024 + 1],
        };
        assert!(save_conversation_message(path.to_str().unwrap(), &TEST_KEY, conversation, &invalid).is_err());
        fs::remove_file(path).expect("remove only isolated history database");
    }

    #[test]
    fn existing_open_does_not_create_missing_database() {
        let path = unique_test_db_path();
        let result = SkyMlsSqliteProvider::open_existing_database(&path, &TEST_KEY);
        assert!(result.is_err());
        assert!(!path.exists());
    }

    #[test]
    fn new_database_creation_refuses_existing_file() {
        let path = unique_test_db_path();
        fs::write(&path, b"preserve-existing-test-file").expect("create sentinel file");
        let result = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY);
        assert!(result.is_err());
        assert_eq!(
            fs::read(&path).expect("read preserved sentinel"),
            b"preserve-existing-test-file"
        );
        fs::remove_file(path).expect("remove only this test's sentinel file");
    }
    #[test]
    fn conversation_group_mapping_is_persisted_and_never_silently_replaced() {
        let path = unique_test_db_path();
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &TEST_KEY)
            .expect("initialize isolated mapping database");
        drop(provider);
        let group = openmls::prelude::GroupId::from_slice(b"sky-test-group");
        let group_bytes = group.tls_serialize_detached().expect("serialize test GroupId");
        let conversation = "123e4567-e89b-42d3-a456-426614174000";
        assert_eq!(
            load_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation)
                .expect("load missing mapping"),
            None,
        );
        save_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation, &group_bytes)
            .expect("save mapping");
        assert_eq!(
            load_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation)
                .expect("reload mapping"),
            Some(group_bytes.clone()),
        );
        let other_group = openmls::prelude::GroupId::from_slice(b"other-group")
            .tls_serialize_detached().expect("serialize other GroupId");
        assert_eq!(
            save_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation, &other_group)
                .unwrap_err(),
            "mls_conversation_group_mapping_conflict",
        );
        assert_eq!(
            load_conversation_group_mapping(path.to_str().unwrap(), &TEST_KEY, conversation)
                .expect("mapping remains unchanged"),
            Some(group_bytes),
        );
        fs::remove_file(path).expect("remove only isolated mapping database");
    }


}
