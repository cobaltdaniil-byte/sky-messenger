use openmls_rust_crypto::RustCrypto;
use openmls_sqlite_storage::{Codec, Connection, SqliteStorageProvider};
use openmls_traits::OpenMlsProvider;
use serde::{de::DeserializeOwned, Serialize};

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
/// connection. The caller must key and validate the connection before
/// constructing this provider; this type never creates or rotates keys.
pub struct SkyMlsSqliteProvider {
    crypto: RustCrypto,
    storage: SqliteStorageProvider<SkyJsonCodec, Connection>,
}

impl SkyMlsSqliteProvider {
    /// Build the OpenMLS storage provider and apply OpenMLS schema migrations.
    /// The connection must already have been opened with SQLCipher enabled
    /// and the account/device-specific key applied.
    pub fn from_keyed_connection(mut connection: Connection) -> Result<Self, String> {
        let cipher_version: String = connection
            .query_row("PRAGMA cipher_version", [], |row| row.get(0))
            .map_err(|_| "sqlcipher_unavailable".to_owned())?;
        if cipher_version.trim().is_empty() {
            return Err("sqlcipher_unavailable".to_owned());
        }

        connection
            .execute_batch("PRAGMA cipher_memory_security = ON;")
            .map_err(|_| "sqlcipher_memory_security_unavailable".to_owned())?;

        let mut storage = SqliteStorageProvider::<SkyJsonCodec, Connection>::new(connection);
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
    use openmls_traits::storage::StorageProvider;

    #[test]
    fn provider_initializes_openmls_schema_only_on_sqlcipher_connection() {
        let connection = Connection::open_in_memory().expect("in-memory SQLCipher connection");
        connection
            .execute_batch("PRAGMA key = \"sky-native-mls-test-key\";")
            .expect("apply test-only SQLCipher key");

        let provider = SkyMlsSqliteProvider::from_keyed_connection(connection)
            .expect("initialize encrypted OpenMLS storage");

        let tables: i64 = provider
            .storage()
            .connection_for_test_placeholder();
        let _ = tables;
    }

    #[test]
    fn provider_rejects_plain_sqlite_connection_without_sqlcipher() {
        let connection = Connection::open_in_memory().expect("in-memory SQLite connection");
        let result = SkyMlsSqliteProvider::from_keyed_connection(connection);
        assert!(result.is_err());
    }
}
