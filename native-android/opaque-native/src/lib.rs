use argon2::{Algorithm, Argon2, ParamsBuilder, Version};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use generic_array::{ArrayLength, GenericArray};
use jni::objects::{JByteArray, JObject};
use jni::sys::jbyteArray;
use jni::JNIEnv;
use opaque_ke::ciphersuite::CipherSuite;
use opaque_ke::errors::InternalError;
use opaque_ke::ksf::Ksf;
use opaque_ke::rand::rngs::OsRng;
use opaque_ke::{
    ClientLogin, ClientLoginFinishParameters, ClientRegistration,
    ClientRegistrationFinishParameters, CredentialResponse, Identifiers,
    RegistrationResponse,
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

#[cfg(test)]
mod tests {
    use super::*;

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
