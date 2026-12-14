use argon2::{Algorithm, Argon2, ParamsBuilder, Version};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use generic_array::{ArrayLength, GenericArray};
use ed25519_dalek::{Signer, SigningKey};
use hkdf::Hkdf;
use jni::objects::{JByteArray, JObject};
use jni::sys::jbyteArray;
use jni::JNIEnv;
use opaque_ke::ciphersuite::CipherSuite;
use opaque_ke::errors::InternalError;
use opaque_ke::ksf::Ksf;
use rand::rngs::OsRng;
use opaque_ke::{
    ClientLogin, ClientLoginFinishParameters, ClientRegistration,
    ClientRegistrationFinishParameters, CredentialFinalization, CredentialRequest,
    CredentialResponse, Identifiers, RegistrationResponse, ServerLogin,
    ServerLoginParameters, ServerRegistration, ServerSetup,
};
use serde_json::{json, Value};
use std::panic::{catch_unwind, AssertUnwindSafe};
use zeroize::{Zeroize, Zeroizing};

/// This suite is intentionally byte-compatible with @serenity-kit/opaque 1.1.0.
struct SkyOpaqueCipherSuite;

impl CipherSuite for SkyOpaqueCipherSuite {
    type OprfCs = opaque_ke::Ristretto255;
    type KeyExchange = opaque_ke::TripleDh<opaque_ke::Ristretto255, sha2::Sha512>;
    type Ksf = SkyArgon2Ksf;
}

/// Exact serenity-kit "memory-constrained" Argon2id KSF.
/// Argon2id v=19, t=3, m=65536 KiB, p=4, fixed all-zero 16-byte salt.
#[derive(Default)]
struct SkyArgon2Ksf {
    argon: Argon2<'static>,
}

impl Ksf for SkyArgon2Ksf {
    fn hash<L: ArrayLength<u8>>(
        &self,
        input: GenericArray<u8, L>,
    ) -> Result<GenericArray<u8, L>, InternalError> {
        let mut output = GenericArray::default();
        self.argon
            .hash_password_into(
                &input,
                &[0; argon2::RECOMMENDED_SALT_LEN],
                &mut output,
            )
            .map_err(|_| InternalError::KsfError)?;
        Ok(output)
    }
}

fn memory_constrained_ksf() -> Result<SkyArgon2Ksf, &'static str> {
    let mut params = ParamsBuilder::default();
    params.t_cost(3);
    params.m_cost(1 << 16);
    params.p_cost(4);
    let params = params
        .build()
        .map_err(|_| "opaque_ksf_configuration_invalid")?;
    Ok(SkyArgon2Ksf {
        argon: Argon2::new(Algorithm::Argon2id, Version::V0x13, params),
    })
}

const RECOVERY_AUTH_SALT: &[u8] = b"SKY-MESSENGER|RECOVERY-AUTH|HKDF-SALT|v1";
const RECOVERY_AUTH_INFO: &[u8] = b"SKY-MESSENGER|RECOVERY-AUTH|ED25519-SEED|v1";

fn derive_recovery_signing_seed(bip39_seed: &[u8]) -> Result<Zeroizing<[u8; 32]>, &'static str> {
    if bip39_seed.len() != 64 {
        return Err("recovery_bip39_seed_length_invalid");
    }
    let hkdf = Hkdf::<sha2::Sha256>::new(Some(RECOVERY_AUTH_SALT), bip39_seed);
    let mut signing_seed = Zeroizing::new([0u8; 32]);
    hkdf.expand(RECOVERY_AUTH_INFO, signing_seed.as_mut())
        .map_err(|_| "recovery_auth_hkdf_failed")?;
    Ok(signing_seed)
}

fn recovery_public_key(bip39_seed: &[u8]) -> Result<Value, &'static str> {
    let signing_seed = derive_recovery_signing_seed(bip39_seed)?;
    let signing_key = SigningKey::from_bytes(&*signing_seed);
    Ok(json!({
        "success": true,
        "publicKey": URL_SAFE_NO_PAD.encode(signing_key.verifying_key().to_bytes())
    }))
}

fn decode_recovery_token(value: &[u8]) -> Result<String, &'static str> {
    let text = std::str::from_utf8(value).map_err(|_| "recovery_challenge_not_utf8")?;
    if text.len() != 43 || !text.bytes().all(|byte|
        byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
    ) {
        return Err("recovery_challenge_format_invalid");
    }
    let decoded = URL_SAFE_NO_PAD.decode(text)
        .map_err(|_| "recovery_challenge_format_invalid")?;
    if decoded.len() != 32 || URL_SAFE_NO_PAD.encode(&decoded) != text {
        return Err("recovery_challenge_format_invalid");
    }
    Ok(text.to_owned())
}

fn sign_recovery_challenge(
    bip39_seed: &[u8],
    challenge_id: &[u8],
    challenge_nonce: &[u8],
) -> Result<Value, &'static str> {
    let id = decode_recovery_token(challenge_id)?;
    let nonce = decode_recovery_token(challenge_nonce)?;
    let signing_seed = derive_recovery_signing_seed(bip39_seed)?;
    let signing_key = SigningKey::from_bytes(&*signing_seed);
    let message = format!("SKY-MESSENGER|RECOVERY-AUTH|v1|{}|{}", id, nonce);
    let signature = signing_key.sign(message.as_bytes());
    Ok(json!({
        "success": true,
        "signature": URL_SAFE_NO_PAD.encode(signature.to_bytes())
    }))
}

fn decode_protocol_value(value: &[u8]) -> Result<Zeroizing<Vec<u8>>, &'static str> {
    let encoded = std::str::from_utf8(value).map_err(|_| "opaque_input_not_utf8")?;
    let decoded = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| "opaque_protocol_value_invalid_base64url")?;
    Ok(Zeroizing::new(decoded))
}

fn client_registration_start(password: &[u8]) -> Result<Value, &'static str> {
    let mut rng = OsRng;
    let start = ClientRegistration::<SkyOpaqueCipherSuite>::start(&mut rng, password)
        .map_err(|_| "opaque_registration_start_failed")?;

    Ok(json!({
        "clientRegistrationState": URL_SAFE_NO_PAD.encode(start.state.serialize()),
        "registrationRequest": URL_SAFE_NO_PAD.encode(start.message.serialize())
    }))
}

fn client_registration_finish(
    password: &[u8],
    state_b64: &[u8],
    response_b64: &[u8],
) -> Result<Value, &'static str> {
    let state_bytes = decode_protocol_value(state_b64)?;
    let response_bytes = decode_protocol_value(response_b64)?;
    let state = ClientRegistration::<SkyOpaqueCipherSuite>::deserialize(&state_bytes)
        .map_err(|_| "opaque_registration_state_invalid")?;
    let response = RegistrationResponse::deserialize(&response_bytes)
        .map_err(|_| "opaque_registration_response_invalid")?;

    let ksf = memory_constrained_ksf()?;
    let identifiers = Identifiers {
        client: None,
        server: None,
    };
    let finish_parameters =
        ClientRegistrationFinishParameters::new(identifiers, Some(&ksf));
    let mut rng = OsRng;

    let finish = state
        .finish(&mut rng, password, response, finish_parameters)
        .map_err(|_| "opaque_registration_finish_failed")?;

    Ok(json!({
        "success": true,
        "registrationRecord": URL_SAFE_NO_PAD.encode(finish.message.serialize()),
        "exportKey": URL_SAFE_NO_PAD.encode(finish.export_key),
        "serverStaticPublicKey": URL_SAFE_NO_PAD.encode(finish.server_s_pk.serialize())
    }))
}

fn client_login_start(password: &[u8]) -> Result<Value, &'static str> {
    let mut rng = OsRng;
    let start = ClientLogin::<SkyOpaqueCipherSuite>::start(&mut rng, password)
        .map_err(|_| "opaque_login_start_failed")?;

    Ok(json!({
        "clientLoginState": URL_SAFE_NO_PAD.encode(start.state.serialize()),
        "startLoginRequest": URL_SAFE_NO_PAD.encode(start.message.serialize())
    }))
}

fn client_login_finish(
    password: &[u8],
    state_b64: &[u8],
    response_b64: &[u8],
) -> Result<Value, &'static str> {
    let state_bytes = decode_protocol_value(state_b64)?;
    let response_bytes = decode_protocol_value(response_b64)?;
    let state = ClientLogin::<SkyOpaqueCipherSuite>::deserialize(&state_bytes)
        .map_err(|_| "opaque_login_state_invalid")?;
    let response = CredentialResponse::deserialize(&response_bytes)
        .map_err(|_| "opaque_login_response_invalid")?;

    let ksf = memory_constrained_ksf()?;
    let identifiers = Identifiers {
        client: None,
        server: None,
    };
    let finish_parameters = ClientLoginFinishParameters::new(
        None,
        identifiers,
        Some(&ksf),
    );
    let mut rng = OsRng;

    let finish = match state.finish(&mut rng, password, response, finish_parameters) {
        Ok(value) => value,
        // Match @serenity-kit/opaque: a client-detected credential failure is a null result.
        Err(_) => return Ok(json!({ "success": false })),
    };

    Ok(json!({
        "success": true,
        "finishLoginRequest": URL_SAFE_NO_PAD.encode(finish.message.serialize()),
        "sessionKey": URL_SAFE_NO_PAD.encode(finish.session_key),
        "exportKey": URL_SAFE_NO_PAD.encode(finish.export_key),
        "serverStaticPublicKey": URL_SAFE_NO_PAD.encode(finish.server_s_pk.serialize())
    }))
}

fn read_jbyte_array<'local>(
    env: &mut JNIEnv<'local>,
    value: JByteArray<'local>,
) -> Result<Zeroizing<Vec<u8>>, &'static str> {
    env.convert_byte_array(&value)
        .map(Zeroizing::new)
        .map_err(|_| "opaque_native_input_unavailable")
}

fn return_json<'local>(
    mut env: JNIEnv<'local>,
    operation: impl FnOnce(&mut JNIEnv<'local>) -> Result<Value, &'static str>,
) -> jbyteArray {
    let result = catch_unwind(AssertUnwindSafe(|| operation(&mut env)))
        .unwrap_or(Err("opaque_native_internal_error"));
    let value = match result {
        Ok(value) => value,
        Err(code) => json!({ "error": code }),
    };
    let mut bytes = serde_json::to_vec(&value)
        .unwrap_or_else(|_| br#"{"error":"opaque_native_serialization_failed"}"#.to_vec());
    let output = env
        .byte_array_from_slice(&bytes)
        .map(|array| array.into_raw())
        .unwrap_or(std::ptr::null_mut());
    bytes.zeroize();
    output
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_nativeapp_crypto_OpaqueNative_nativeStartRegistration(
    env: JNIEnv<'_>,
    _this: JObject<'_>,
    password: JByteArray<'_>,
) -> jbyteArray {
    return_json(env, |env| {
        let password = read_jbyte_array(env, password)?;
        client_registration_start(&password)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_nativeapp_crypto_OpaqueNative_nativeFinishRegistration(
    env: JNIEnv<'_>,
    _this: JObject<'_>,
    password: JByteArray<'_>,
    state: JByteArray<'_>,
    response: JByteArray<'_>,
) -> jbyteArray {
    return_json(env, |env| {
        let password = read_jbyte_array(env, password)?;
        let state = read_jbyte_array(env, state)?;
        let response = read_jbyte_array(env, response)?;
        client_registration_finish(&password, &state, &response)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_nativeapp_crypto_OpaqueNative_nativeStartLogin(
    env: JNIEnv<'_>,
    _this: JObject<'_>,
    password: JByteArray<'_>,
) -> jbyteArray {
    return_json(env, |env| {
        let password = read_jbyte_array(env, password)?;
        client_login_start(&password)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_nativeapp_crypto_OpaqueNative_nativeFinishLogin(
    env: JNIEnv<'_>,
    _this: JObject<'_>,
    password: JByteArray<'_>,
    state: JByteArray<'_>,
    response: JByteArray<'_>,
) -> jbyteArray {
    return_json(env, |env| {
        let password = read_jbyte_array(env, password)?;
        let state = read_jbyte_array(env, state)?;
        let response = read_jbyte_array(env, response)?;
        client_login_finish(&password, &state, &response)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_nativeapp_recovery_SkyRecoveryAuthNative_nativeRecoveryPublicKey(
    env: JNIEnv<'_>,
    _this: JObject<'_>,
    seed: JByteArray<'_>,
) -> jbyteArray {
    return_json(env, |env| {
        let seed = read_jbyte_array(env, seed)?;
        recovery_public_key(&seed)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_nativeapp_recovery_SkyRecoveryAuthNative_nativeSignRecoveryChallenge(
    env: JNIEnv<'_>,
    _this: JObject<'_>,
    seed: JByteArray<'_>,
    challenge_id: JByteArray<'_>,
    challenge_nonce: JByteArray<'_>,
) -> jbyteArray {
    return_json(env, |env| {
        let seed = read_jbyte_array(env, seed)?;
        let challenge_id = read_jbyte_array(env, challenge_id)?;
        let challenge_nonce = read_jbyte_array(env, challenge_nonce)?;
        sign_recovery_challenge(&seed, &challenge_id, &challenge_nonce)
    })
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn native_opaque_registration_and_login_round_trip_matches_server_protocol() {
        let password = b"SKY cross implementation test password";
        let user_identifier = b"sky-test-account-uuid";
        let mut rng = OsRng;
        let server_setup = ServerSetup::<SkyOpaqueCipherSuite>::new(&mut rng);

        let registration_start =
            ClientRegistration::<SkyOpaqueCipherSuite>::start(&mut rng, password)
                .expect("client registration start");
        let server_registration =
            ServerRegistration::<SkyOpaqueCipherSuite>::start(
                &server_setup,
                registration_start.message,
                user_identifier,
            )
            .expect("server registration response");
        let registration_ksf = memory_constrained_ksf().expect("registration KSF");
        let registration_finish = registration_start
            .state
            .finish(
                &mut rng,
                password,
                server_registration.message,
                ClientRegistrationFinishParameters::new(
                    Identifiers { client: None, server: None },
                    Some(&registration_ksf),
                ),
            )
            .expect("client registration finish");
        let registration_record =
            ServerRegistration::<SkyOpaqueCipherSuite>::deserialize(
                &registration_finish.message.serialize(),
            )
            .expect("deserialize registration record");

        let login_start =
            ClientLogin::<SkyOpaqueCipherSuite>::start(&mut rng, password)
                .expect("client login start");
        let server_login = ServerLogin::<SkyOpaqueCipherSuite>::start(
            &mut rng,
            &server_setup,
            Some(registration_record),
            CredentialRequest::deserialize(&login_start.message.serialize())
                .expect("deserialize credential request"),
            user_identifier,
            ServerLoginParameters {
                identifiers: Identifiers { client: None, server: None },
                context: None,
            },
        )
        .expect("server login response");
        let login_ksf = memory_constrained_ksf().expect("login KSF");
        let client_finish = login_start
            .state
            .finish(
                &mut rng,
                password,
                CredentialResponse::deserialize(&server_login.message.serialize())
                    .expect("deserialize credential response"),
                ClientLoginFinishParameters::new(
                    None,
                    Identifiers { client: None, server: None },
                    Some(&login_ksf),
                ),
            )
            .expect("native client accepts server credentials");
        let server_finish = server_login
            .state
            .finish(
                CredentialFinalization::deserialize(&client_finish.message.serialize())
                    .expect("deserialize credential finalization"),
                ServerLoginParameters {
                    identifiers: Identifiers { client: None, server: None },
                    context: None,
                },
            )
            .expect("server accepts native client finalization");

        assert_eq!(client_finish.session_key, server_finish.session_key);
        assert_eq!(client_finish.export_key, registration_finish.export_key);
    }

    #[test]
    fn native_opaque_client_rejects_wrong_password_for_server_registration() {
        let correct_password = b"SKY correct cross implementation password";
        let wrong_password = b"SKY incorrect cross implementation password";
        let user_identifier = b"sky-test-account-uuid";
        let mut rng = OsRng;
        let server_setup = ServerSetup::<SkyOpaqueCipherSuite>::new(&mut rng);

        let registration_start =
            ClientRegistration::<SkyOpaqueCipherSuite>::start(&mut rng, correct_password)
                .expect("client registration start");
        let server_registration =
            ServerRegistration::<SkyOpaqueCipherSuite>::start(
                &server_setup,
                registration_start.message,
                user_identifier,
            )
            .expect("server registration response");
        let registration_ksf = memory_constrained_ksf().expect("registration KSF");
        let registration_finish = registration_start
            .state
            .finish(
                &mut rng,
                correct_password,
                server_registration.message,
                ClientRegistrationFinishParameters::new(
                    Identifiers { client: None, server: None },
                    Some(&registration_ksf),
                ),
            )
            .expect("client registration finish");
        let registration_record =
            ServerRegistration::<SkyOpaqueCipherSuite>::deserialize(
                &registration_finish.message.serialize(),
            )
            .expect("deserialize registration record");

        let login_start =
            ClientLogin::<SkyOpaqueCipherSuite>::start(&mut rng, wrong_password)
                .expect("client login start");
        let server_login = ServerLogin::<SkyOpaqueCipherSuite>::start(
            &mut rng,
            &server_setup,
            Some(registration_record),
            CredentialRequest::deserialize(&login_start.message.serialize())
                .expect("deserialize credential request"),
            user_identifier,
            ServerLoginParameters {
                identifiers: Identifiers { client: None, server: None },
                context: None,
            },
        )
        .expect("server login response");
        let login_ksf = memory_constrained_ksf().expect("login KSF");
        let result = login_start.state.finish(
            &mut rng,
            wrong_password,
            CredentialResponse::deserialize(&server_login.message.serialize())
                .expect("deserialize credential response"),
            ClientLoginFinishParameters::new(
                None,
                Identifiers { client: None, server: None },
                Some(&login_ksf),
            ),
        );
        assert!(result.is_err(), "Wrong password must be rejected by the native OPAQUE client");
    }

    #[test]
    fn recovery_auth_hkdf_matches_the_sky_v1_vector() {
        let seed: Vec<u8> = (0u8..64u8).collect();
        let derived = derive_recovery_signing_seed(&seed).expect("derive recovery signing seed");
        assert_eq!(
            derived.iter().map(|byte| format!("{:02x}", byte)).collect::<String>(),
            "38604024594fbb7c4e13baf4a35b6ef6524e4f862688d43608afc6afe52ecdba"
        );
    }

    #[test]
    fn recovery_challenge_signature_is_deterministic_and_verifiable() {
        let seed: Vec<u8> = (0u8..64u8).collect();
        let id = URL_SAFE_NO_PAD.encode([7u8; 32]);
        let nonce = URL_SAFE_NO_PAD.encode([9u8; 32]);
        let first = sign_recovery_challenge(&seed, id.as_bytes(), nonce.as_bytes())
            .expect("sign challenge");
        let second = sign_recovery_challenge(&seed, id.as_bytes(), nonce.as_bytes())
            .expect("sign challenge again");
        assert_eq!(first["signature"], second["signature"]);
        let signing_seed = derive_recovery_signing_seed(&seed).expect("derive seed");
        let key = SigningKey::from_bytes(&*signing_seed);
        let signature_bytes = URL_SAFE_NO_PAD.decode(first["signature"].as_str().unwrap()).unwrap();
        let signature = ed25519_dalek::Signature::from_slice(&signature_bytes).unwrap();
        let message = format!(
            "SKY-MESSENGER|RECOVERY-AUTH|v1|{}|{}",
            id, nonce
        );
        key.verifying_key().verify_strict(message.as_bytes(), &signature)
            .expect("strict Ed25519 verification");
    }

    #[test]
    fn recovery_challenge_rejects_noncanonical_tokens() {
        let seed: Vec<u8> = (0u8..64u8).collect();
        assert_eq!(
            sign_recovery_challenge(&seed, b"not-a-token", b"also-not-a-token").unwrap_err(),
            "recovery_challenge_format_invalid"
        );
    }

    #[test]
    fn native_registration_start_returns_protocol_state_and_request() {
        let value = client_registration_start(b"SKY test password").expect("registration start");
        assert!(value["clientRegistrationState"].as_str().unwrap().len() > 40);
        assert!(value["registrationRequest"].as_str().unwrap().len() > 40);
    }

    #[test]
    fn native_login_start_returns_protocol_state_and_request() {
        let value = client_login_start(b"SKY test password").expect("login start");
        assert!(value["clientLoginState"].as_str().unwrap().len() > 40);
        assert!(value["startLoginRequest"].as_str().unwrap().len() > 40);
    }

    #[test]
    fn native_login_start_is_fresh_each_time() {
        let first = client_login_start(b"SKY test password").expect("first start");
        let second = client_login_start(b"SKY test password").expect("second start");
        assert_ne!(first["startLoginRequest"], second["startLoginRequest"]);
    }

    #[test]
    fn memory_constrained_argon2_configuration_is_available() {
        assert!(memory_constrained_ksf().is_ok());
    }
}
