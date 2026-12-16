use crate::{
    storage::SkyMlsSqliteProvider,
};
use openmls::prelude::{BasicCredential, CredentialWithKey, KeyPackage, OpenMlsCrypto};
use openmls_traits::signatures::Signer;
use openmls::prelude::tls_codec::{Deserialize, Serialize};
use openmls_traits::OpenMlsProvider;
use serde::{Deserialize as SerdeDeserialize, Serialize as SerdeSerialize};
use openmls_rust_crypto::RustCrypto;
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

#[derive(SerdeSerialize)]
#[serde(rename_all = "camelCase")]
struct SkyMlsDeviceCredentialIdentity<'a> {
    version: u8,
    account_public_id: &'a str,
    device_id: &'a str,
    signing_key_fingerprint: &'a str,
}

pub(crate) fn encode_base64url_no_pad(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut output = String::with_capacity((bytes.len() * 4 + 2) / 3);
    let mut index = 0;
    while index + 3 <= bytes.len() {
        let value = ((bytes[index] as u32) << 16)
            | ((bytes[index + 1] as u32) << 8)
            | bytes[index + 2] as u32;
        output.push(ALPHABET[((value >> 18) & 63) as usize] as char);
        output.push(ALPHABET[((value >> 12) & 63) as usize] as char);
        output.push(ALPHABET[((value >> 6) & 63) as usize] as char);
        output.push(ALPHABET[(value & 63) as usize] as char);
        index += 3;
    }
    match bytes.len() - index {
        1 => {
            let value = (bytes[index] as u32) << 16;
            output.push(ALPHABET[((value >> 18) & 63) as usize] as char);
            output.push(ALPHABET[((value >> 12) & 63) as usize] as char);
        }
        2 => {
            let value = ((bytes[index] as u32) << 16) | ((bytes[index + 1] as u32) << 8);
            output.push(ALPHABET[((value >> 18) & 63) as usize] as char);
            output.push(ALPHABET[((value >> 12) & 63) as usize] as char);
            output.push(ALPHABET[((value >> 6) & 63) as usize] as char);
        }
        _ => {}
    }
    output
}

pub(crate) fn valid_account_id(value: &str) -> bool {
    value == "1" || (value.len() == 9 && value.bytes().all(|b| b.is_ascii_digit()))
}

pub(crate) fn valid_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && [8, 13, 18, 23].iter().all(|index| bytes[*index] == b'-')
        && bytes[14].is_ascii_hexdigit()
        && matches!(bytes[14].to_ascii_lowercase(), b'1'..=b'8')
        && matches!(bytes[19].to_ascii_lowercase(), b'8' | b'9' | b'a' | b'b')
        && bytes.iter().enumerate().all(|(index, byte)| {
            [8, 13, 18, 23].contains(&index)
                || byte.is_ascii_hexdigit()
        })
}

pub(crate) fn valid_fingerprint(value: &str) -> bool {
    value.len() == 43
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
        })
}

#[derive(SerdeDeserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ParsedSkyMlsDeviceCredentialIdentity {
    version: u8,
    account_public_id: String,
    device_id: String,
    signing_key_fingerprint: String,
}

/// Validates an untrusted public KeyPackage before publication or group use.
/// This checks the OpenMLS signature and binds the BasicCredential identity to
/// the authenticated server metadata and registered Ed25519 public key.
pub fn validate_device_key_package(
    encoded: &[u8],
    expected_account_public_id: &str,
    expected_device_id: &str,
    expected_signing_key_fingerprint: &str,
    expected_signing_public_key: &[u8],
) -> Result<(), String> {
    if encoded.is_empty() || encoded.len() > 256 * 1024 {
        return Err("mls_key_package_size_invalid".to_owned());
    }
    if !valid_account_id(expected_account_public_id) || !valid_uuid(expected_device_id) {
        return Err("mls_key_package_identity_invalid".to_owned());
    }
    if !valid_fingerprint(expected_signing_key_fingerprint) || expected_signing_public_key.len() != 32 {
        return Err("mls_registered_signing_key_invalid".to_owned());
    }
    let digest = Sha256::digest(expected_signing_public_key);
    if encode_base64url_no_pad(&digest) != expected_signing_key_fingerprint {
        return Err("mls_registered_signing_key_fingerprint_mismatch".to_owned());
    }

    let mut input = encoded;
    let key_package_in = openmls::prelude::KeyPackageIn::tls_deserialize(&mut input)
        .map_err(|_| "mls_key_package_deserialization_failed".to_owned())?;
    if !input.is_empty() {
        return Err("mls_key_package_trailing_bytes".to_owned());
    }
    let crypto = RustCrypto::default();
    let key_package = key_package_in
        .validate(&crypto, openmls::prelude::ProtocolVersion::Mls10)
        .map_err(|_| "mls_key_package_signature_invalid".to_owned())?;
    if key_package.ciphersuite() != crate::sky_ciphersuite() {
        return Err("mls_key_package_ciphersuite_mismatch".to_owned());
    }

    let basic_credential = BasicCredential::try_from(
        key_package.leaf_node().credential().clone(),
    ).map_err(|_| "mls_key_package_credential_type_invalid".to_owned())?;
    let identity: ParsedSkyMlsDeviceCredentialIdentity =
        serde_json::from_slice(basic_credential.identity())
            .map_err(|_| "mls_key_package_credential_invalid".to_owned())?;
    if identity.version != 1
        || identity.account_public_id != expected_account_public_id
        || identity.device_id != expected_device_id
        || identity.signing_key_fingerprint != expected_signing_key_fingerprint
    {
        return Err("mls_key_package_credential_mismatch".to_owned());
    }
    if key_package.leaf_node().signature_key().as_slice() != expected_signing_public_key {
        return Err("mls_key_package_signing_key_mismatch".to_owned());
    }
    Ok(())
}

/// Generates a real OpenMLS 0x0001 KeyPackage. OpenMLS persists the associated
/// HPKE private material through the encrypted provider storage. The signature
/// is delegated to the registered AndroidKeyStore device key.
pub fn generate_device_key_package<S: Signer>(
    path: &str,
    storage_key: &[u8; 32],
    signer: &S,
    account_public_id: &str,
    device_id: &str,
    signing_key_fingerprint: &str,
    signing_public_key: &[u8],
) -> Result<Vec<u8>, String> {
    if !valid_account_id(account_public_id) {
        return Err("mls_account_public_id_invalid".to_owned());
    }
    if !valid_uuid(device_id) {
        return Err("mls_device_id_invalid".to_owned());
    }
    if !valid_fingerprint(signing_key_fingerprint) || signing_public_key.len() != 32 {
        return Err("mls_registered_signing_key_invalid".to_owned());
    }
    let digest = Sha256::digest(signing_public_key);
    if encode_base64url_no_pad(&digest) != signing_key_fingerprint {
        return Err("mls_registered_signing_key_fingerprint_mismatch".to_owned());
    }

    let provider = SkyMlsSqliteProvider::open_existing_database(path, storage_key)?;
    provider.crypto().supports(crate::sky_ciphersuite())
        .map_err(|_| "native_mls_ciphersuite_unavailable".to_owned())?;

    let identity = SkyMlsDeviceCredentialIdentity {
        version: 1,
        account_public_id,
        device_id,
        signing_key_fingerprint,
    };
    let mut identity_bytes = serde_json::to_vec(&identity)
        .map_err(|_| "mls_device_credential_encoding_failed".to_owned())?;
    let credential = BasicCredential::new(identity_bytes.clone());
    identity_bytes.zeroize();

    let credential_with_key = CredentialWithKey {
        credential: credential.into(),
        signature_key: signing_public_key.to_vec().into(),
    };
    let bundle = KeyPackage::builder()
        .build(crate::sky_ciphersuite(), &provider, signer, credential_with_key)
        .map_err(|_| "mls_key_package_generation_failed".to_owned())?;
    let mut encoded = bundle.key_package()
        .tls_serialize_detached()
        .map_err(|_| "mls_key_package_serialization_failed".to_owned())?;

    if encoded.is_empty() || encoded.len() > 256 * 1024 {
        encoded.zeroize();
        return Err("mls_key_package_size_invalid".to_owned());
    }
    // The bundle's private HPKE keys were stored by OpenMLS in SQLCipher.
    Ok(encoded)
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_uuid_validation_matches_server_rfc4122_contract() {
        assert!(valid_uuid("123e4567-e89b-42d3-a456-426614174000"));
        assert!(valid_uuid("123E4567-E89B-42D3-A456-426614174000"));
        assert!(!valid_uuid("123e4567-e89b-02d3-a456-426614174000"));
        assert!(!valid_uuid("123e4567-e89b-42d3-7456-426614174000"));
        assert!(!valid_uuid("123e4567-e89b-42d3-a456-42661417400z"));
    }

    #[test]
    fn base64url_fingerprint_encoding_matches_sha256_contract() {
        let digest = Sha256::digest([]);
        assert_eq!(
            encode_base64url_no_pad(&digest),
            "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU"
        );
    }

    #[test]
    fn credential_identity_uses_exact_server_contract_fields() {
        let identity = SkyMlsDeviceCredentialIdentity {
            version: 1,
            account_public_id: "123456789",
            device_id: "123e4567-e89b-12d3-a456-426614174000",
            signing_key_fingerprint: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        };
        let encoded = serde_json::to_vec(&identity).expect("serialize device credential");
        let value: serde_json::Value =
            serde_json::from_slice(&encoded).expect("parse device credential");
        assert_eq!(value.as_object().unwrap().len(), 4);
        assert_eq!(value["version"], 1);
        assert_eq!(value["accountPublicId"], "123456789");
        assert_eq!(value["deviceId"], "123e4567-e89b-12d3-a456-426614174000");
        assert_eq!(
            value["signingKeyFingerprint"],
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        );
    }



    #[test]
    fn generated_key_package_is_signed_and_private_bundle_survives_sqlcipher_reopen() {
        use openmls::prelude::{KeyPackageIn, ProtocolVersion};
        use openmls_basic_credential::SignatureKeyPair;
        use openmls_traits::{OpenMlsProvider, storage::StorageProvider};
        use openmls::prelude::tls_codec::Deserialize;
        use std::{fs, path::PathBuf, sync::atomic::{AtomicU64, Ordering}};

        static NEXT_DB: AtomicU64 = AtomicU64::new(0);
        let path: PathBuf = std::env::temp_dir().join(format!(
            "sky-key-package-roundtrip-{}-{}.db",
            std::process::id(), NEXT_DB.fetch_add(1, Ordering::Relaxed)
        ));
        let storage_key = [0x6d; 32];
        let provider = SkyMlsSqliteProvider::initialize_new_database(&path, &storage_key)
            .expect("create isolated SQLCipher test store");
        drop(provider);

        let signer = SignatureKeyPair::new(crate::sky_ciphersuite().signature_algorithm())
            .expect("create ephemeral test-only signing key");
        let public_key = signer.to_public_vec();
        let fingerprint = encode_base64url_no_pad(&Sha256::digest(&public_key));
        let encoded = generate_device_key_package(
            path.to_str().expect("UTF-8 temp path"),
            &storage_key,
            &signer,
            "123456789",
            "123e4567-e89b-42d3-a456-426614174000",
            &fingerprint,
            &public_key,
        ).expect("generate and persist test KeyPackage");

        let mut input = encoded.as_slice();
        let key_package_in = KeyPackageIn::tls_deserialize(&mut input)
            .expect("deserialize public TLS KeyPackage");
        assert!(input.is_empty(), "serialized KeyPackage must have no trailing bytes");

        let reopened = SkyMlsSqliteProvider::open_existing_database(&path, &storage_key)
            .expect("reopen SQLCipher after KeyPackage generation");
        let key_package = key_package_in
            .validate(reopened.crypto(), ProtocolVersion::Mls10)
            .expect("verify KeyPackage signature and structure");
        assert_eq!(key_package.ciphersuite(), crate::sky_ciphersuite());
        assert_eq!(key_package.leaf_node().signature_key().as_slice(), public_key.as_slice());

        validate_device_key_package(
            &encoded,
            "123456789",
            "123e4567-e89b-42d3-a456-426614174000",
            &fingerprint,
            &public_key,
        ).expect("validate exact device credential and signature");
        assert!(validate_device_key_package(
            &encoded,
            "123456788",
            "123e4567-e89b-42d3-a456-426614174000",
            &fingerprint,
            &public_key,
        ).is_err(), "another account must not accept this KeyPackage identity");

        assert!(validate_device_key_package(
            &encoded,
            "123456789",
            "123e4567-e89b-42d3-a456-426614174001",
            &fingerprint,
            &public_key,
        ).is_err(), "another device must not accept this KeyPackage identity");
        let mut tampered = encoded.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        assert!(validate_device_key_package(
            &tampered,
            "123456789",
            "123e4567-e89b-42d3-a456-426614174000",
            &fingerprint,
            &public_key,
        ).is_err(), "a modified KeyPackage signature must be rejected");
        tampered.zeroize();

        let package_ref = key_package.hash_ref(reopened.crypto())
            .expect("compute KeyPackage hash reference");
        let stored: Option<openmls::prelude::KeyPackageBundle> = reopened.storage()
            .key_package(&package_ref)
            .expect("load persisted private KeyPackage bundle");
        assert!(stored.is_some(), "HPKE private bundle must survive SQLCipher reopen");
        drop(stored);
        drop(reopened);
        fs::remove_file(path).expect("remove only isolated test database");
    }

}
