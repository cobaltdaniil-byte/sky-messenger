use openmls_rust_crypto::RustCrypto;
use openmls_sqlite_storage::{Codec, Connection, SqliteStorageProvider};
use openmls_traits::OpenMlsProvider;
use serde::{de::DeserializeOwned, Serialize};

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
    pub fn initialize_new_keyed_connection(connection: Connection) -> Result<Self, String> {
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
    pub fn open_existing_keyed_connection(connection: Connection) -> Result<Self, String> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use openmls_traits::crypto::OpenMlsCrypto;
    use rusqlite::OpenFlags;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_TEST_DB: AtomicU64 = AtomicU64::new(0);
    const TEST_KEY: &str = "sky-native-mls-test-key";

    fn keyed_memory_connection() -> Connection {
        let connection = Connection::open_in_memory().expect("in-memory SQLCipher connection");
        connection
            .execute_batch(&format!("PRAGMA key = \"{TEST_KEY}\";"))
            .expect("apply test-only SQLCipher key");
        connection
    }

    fn unique_test_db_path() -> PathBuf {
        let id = NEXT_TEST_DB.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "sky-native-mls-{}-{id}.db",
            std::process::id()
        ))
    }

    fn open_test_db(path: &PathBuf, key: &str) -> Connection {
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .expect("open existing test-only database without CREATE");
        connection
            .execute_batch(&format!("PRAGMA key = \"{key}\";"))
            .expect("apply test-only database key");
        connection
    }

    #[test]
    fn provider_initializes_only_an_empty_sqlcipher_database() {
        let provider = SkyMlsSqliteProvider::initialize_new_keyed_connection(
            keyed_memory_connection(),
        )
        .expect("initialize encrypted OpenMLS storage");
        assert!(provider.crypto().supports(crate::sky_ciphersuite()).is_ok());

        let existing = keyed_memory_connection();
        existing
            .execute_batch("CREATE TABLE preexisting_test_table (id INTEGER PRIMARY KEY);")
            .expect("create test-only preexisting table");
        let result = SkyMlsSqliteProvider::initialize_new_keyed_connection(existing);
        assert!(matches!(result, Err(error) if error == "storage_not_empty"));
    }

    #[test]
    fn provider_rejects_plain_sqlite_connection_without_sqlcipher() {
        let connection = Connection::open_in_memory().expect("in-memory SQLite connection");
        let result = SkyMlsSqliteProvider::initialize_new_keyed_connection(connection);
        assert!(result.is_err());
    }

    #[test]
    fn existing_database_reopens_with_same_key_and_rejects_wrong_key() {
        let path = unique_test_db_path();
        let init = SkyMlsSqliteProvider::initialize_new_keyed_connection(
            open_test_db(&path, TEST_KEY),
        )
        .expect("initialize test database");
        drop(init);

        let reopened = SkyMlsSqliteProvider::open_existing_keyed_connection(
            open_test_db(&path, TEST_KEY),
        )
        .expect("reopen with the same key");
        assert!(reopened.crypto().supports(crate::sky_ciphersuite()).is_ok());
        drop(reopened);

        let wrong_key = SkyMlsSqliteProvider::open_existing_keyed_connection(
            open_test_db(&path, "incorrect-test-key"),
        );
        assert!(wrong_key.is_err());

        fs::remove_file(path).expect("remove only this test's database file");
    }

    #[test]
    fn existing_database_open_does_not_initialize_an_empty_database() {
        let connection = keyed_memory_connection();
        let result = SkyMlsSqliteProvider::open_existing_keyed_connection(connection);
        assert!(result.is_err());
    }
}
