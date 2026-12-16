use openmls::prelude::Ciphersuite;

pub mod jni_bridge;
pub mod keystore_signer;
pub mod key_package;
pub mod group;
pub mod storage;

/// SKY's existing TypeScript MLS client uses RFC 9420 ciphersuite 0x0001.
/// Keep this constant as the single native ciphersuite selection.
pub const SKY_CIPHERSUITE: Ciphersuite =
    Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;

pub fn sky_ciphersuite() -> Ciphersuite {
    SKY_CIPHERSUITE
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_engine_selects_the_existing_sky_ciphersuite() {
        assert_eq!(
            sky_ciphersuite(),
            Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519
        );
        assert_eq!(sky_ciphersuite() as u16, 0x0001);
    }
}
