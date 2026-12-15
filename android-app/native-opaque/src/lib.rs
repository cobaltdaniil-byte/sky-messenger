use argon2::{Algorithm, Argon2, ParamsBuilder, Version};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use jni::{
    objects::{JClass, JString},
    sys::jstring,
    JNIEnv,
};
use opaque_ke::ciphersuite::CipherSuite;
use opaque_ke::errors::{InternalError, ProtocolError};
use opaque_ke::ksf::Ksf;
use opaque_ke::rand::rngs::OsRng;
use opaque_ke::{
    ClientLogin, ClientLoginFinishParameters, ClientRegistration,
    ClientRegistrationFinishParameters, CredentialFinalization, CredentialRequest,
    CredentialResponse, Identifiers, RegistrationRequest, RegistrationResponse, ServerLogin,
    ServerLoginParameters, ServerRegistration, ServerSetup,
};
use rand::rngs::OsRng as RandOsRng;
use serde::{Deserialize, Serialize};
use sha2::{Sha256, Sha512};
use std::panic::{catch_unwind, AssertUnwindSafe};
use zeroize::Zeroize;

struct SkyCipherSuite;

impl CipherSuite for SkyCipherSuite {
    type OprfCs = opaque_ke::Ristretto255;
    type KeyExchange = opaque_ke::TripleDh<opaque_ke::Ristretto255, Sha512>;
    type Ksf = SkyKsf;
}

struct SkyKsf {
    argon: Argon2<'static>,
}

impl Ksf for SkyKsf {
    fn hash<L: generic_array::ArrayLength<u8>>(
        &self,
        input: generic_array::GenericArray<u8, L>,
    ) -> Result<generic_array::GenericArray<u8, L>, InternalError> {
        let mut output = generic_array::GenericArray::default();
        self.argon
            .hash_password_into(&input, &[0; argon2::RECOMMENDED_SALT_LEN], &mut output)
            .map_err(|_| InternalError::KsfError)?;
        Ok(output)
    }
}

fn sky_ksf() -> Result<SkyKsf, String> {
    let mut builder = ParamsBuilder::default();
    builder.t_cost(3);
    builder.m_cost(1 << 16);
    builder.p_cost(4);
    let params = builder
        .build()
        .map_err(|_| "opaque_ksf_configuration_failed".to_string())?;
    Ok(SkyKsf {
        argon: Argon2::new(Algorithm::Argon2id, Version::V0x13, params),
    })
}

fn decode(value: &str, field: &'static str) -> Result<Vec<u8>, String> {
    if value.is_empty() || value.len() > 2_000_000 {
        return Err(format!("opaque_{field}_invalid"));
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| format!("opaque_{field}_invalid"))?;
    if URL_SAFE_NO_PAD.encode(&bytes) != value {
        return Err(format!("opaque_{field}_noncanonical"));
    }
    Ok(bytes)
}

fn encode(value: impl AsRef<[u8]>) -> String {
    URL_SAFE_NO_PAD.encode(value)
}

fn no_identifiers() -> Identifiers<'static> {
    Identifiers {
        client: None,
        server: None,
    }
}

#[derive(Deserialize)]
struct StartInput {
    password: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StartRegistrationOutput {
    client_registration_state: String,
    registration_request: String,
}

#[derive(Deserialize)]
struct FinishRegistrationInput {
    password: String,
    client_registration_state: String,
    registration_response: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FinishRegistrationOutput {
    registration_record: String,
    export_key: String,
    server_static_public_key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StartLoginOutput {
    client_login_state: String,
    start_login_request: String,
}

#[derive(Deserialize)]
struct FinishLoginInput {
    password: String,
    client_login_state: String,
    login_response: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FinishLoginOutput {
    finish_login_request: String,
    session_key: String,
    export_key: String,
    server_static_public_key: String,
}

fn start_registration(mut input: StartInput) -> Result<String, String> {
    if input.password.is_empty() || input.password.len() > 1024 {
        input.password.zeroize();
        return Err("opaque_password_invalid".into());
    }
    let mut rng = OsRng;
    let result = ClientRegistration::<SkyCipherSuite>::start(&mut rng, input.password.as_bytes())
        .map_err(|_| "opaque_registration_start_failed".to_string());
    input.password.zeroize();
    let result = result?;
    serde_json::to_string(&StartRegistrationOutput {
        client_registration_state: encode(result.state.serialize()),
        registration_request: encode(result.message.serialize()),
    })
    .map_err(|_| "opaque_result_serialization_failed".into())
}

fn finish_registration(mut input: FinishRegistrationInput) -> Result<String, String> {
    if input.password.is_empty() || input.password.len() > 1024 {
        input.password.zeroize();
        return Err("opaque_password_invalid".into());
    }
    let result = (|| {
        let mut state_bytes = decode(&input.client_registration_state, "registration_state")?;
        let mut response_bytes = decode(&input.registration_response, "registration_response")?;
        let state = ClientRegistration::<SkyCipherSuite>::deserialize(&state_bytes)
            .map_err(|_| "opaque_registration_state_invalid".to_string())?;
        let response = RegistrationResponse::<SkyCipherSuite>::deserialize(&response_bytes)
            .map_err(|_| "opaque_registration_response_invalid".to_string())?;
        let ksf = sky_ksf()?;
        let mut rng = OsRng;
        let finished = state
            .finish(
                &mut rng,
                input.password.as_bytes(),
                response,
                ClientRegistrationFinishParameters::new(no_identifiers(), Some(&ksf)),
            )
            .map_err(|_| "opaque_registration_finish_failed".to_string())?;
        state_bytes.zeroize();
        response_bytes.zeroize();
        serde_json::to_string(&FinishRegistrationOutput {
            registration_record: encode(finished.message.serialize()),
            export_key: encode(finished.export_key),
            server_static_public_key: encode(finished.server_s_pk.serialize()),
        })
        .map_err(|_| "opaque_result_serialization_failed".into())
    })();
    input.password.zeroize();
    result
}

fn start_login(mut input: StartInput) -> Result<String, String> {
    if input.password.is_empty() || input.password.len() > 1024 {
        input.password.zeroize();
        return Err("opaque_password_invalid".into());
    }
    let mut rng = OsRng;
    let result = ClientLogin::<SkyCipherSuite>::start(&mut rng, input.password.as_bytes())
        .map_err(|_| "opaque_login_start_failed".to_string());
    input.password.zeroize();
    let result = result?;
    serde_json::to_string(&StartLoginOutput {
        client_login_state: encode(result.state.serialize()),
        start_login_request: encode(result.message.serialize()),
    })
    .map_err(|_| "opaque_result_serialization_failed".into())
}

fn finish_login(mut input: FinishLoginInput) -> Result<String, String> {
    if input.password.is_empty() || input.password.len() > 1024 {
        input.password.zeroize();
        return Err("opaque_password_invalid".into());
    }
    let result = (|| {
        let mut state_bytes = decode(&input.client_login_state, "login_state")?;
        let mut response_bytes = decode(&input.login_response, "login_response")?;
        let state = ClientLogin::<SkyCipherSuite>::deserialize(&state_bytes)
            .map_err(|_| "opaque_login_state_invalid".to_string())?;
        let response = CredentialResponse::<SkyCipherSuite>::deserialize(&response_bytes)
            .map_err(|_| "opaque_login_response_invalid".to_string())?;
        let ksf = sky_ksf()?;
        let mut rng = OsRng;
        let finished = state.finish(
            &mut rng,
            input.password.as_bytes(),
            response,
            ClientLoginFinishParameters::new(None, no_identifiers(), Some(&ksf)),
        );
        state_bytes.zeroize();
        response_bytes.zeroize();
        let finished = finished.map_err(|_| "opaque_authentication_failed".to_string())?;
        serde_json::to_string(&FinishLoginOutput {
            finish_login_request: encode(finished.message.serialize()),
            session_key: encode(finished.session_key),
            export_key: encode(finished.export_key),
            server_static_public_key: encode(finished.server_s_pk.serialize()),
        })
        .map_err(|_| "opaque_result_serialization_failed".into())
    })();
    input.password.zeroize();
    result
}

#[derive(Deserialize)]
struct DispatchInput {
    #[serde(flatten)]
    data: serde_json::Value,
}

fn dispatch(operation: &str, payload: &str) -> Result<String, String> {
    match operation {
        "startRegistration" => {
            let input: StartInput = serde_json::from_str(payload)
                .map_err(|_| "opaque_request_invalid".to_string())?;
            start_registration(input)
        }
        "finishRegistration" => {
            let input: FinishRegistrationInput = serde_json::from_str(payload)
                .map_err(|_| "opaque_request_invalid".to_string())?;
            finish_registration(input)
        }
        "startLogin" => {
            let input: StartInput = serde_json::from_str(payload)
                .map_err(|_| "opaque_request_invalid".to_string())?;
            start_login(input)
        }
        "finishLogin" => {
            let input: FinishLoginInput = serde_json::from_str(payload)
                .map_err(|_| "opaque_request_invalid".to_string())?;
            finish_login(input)
        }
        _ => Err("opaque_operation_unsupported".into()),
    }
}

#[derive(Serialize)]
struct ErrorOutput {
    ok: bool,
    error: String,
}

fn error_json(error: String) -> String {
    serde_json::to_string(&ErrorOutput {
        ok: false,
        error,
    })
    .unwrap_or_else(|_| r#"{"ok":false,"error":"opaque_internal_error"}"#.into())
}

#[no_mangle]
pub extern "system" fn Java_com_sky_messenger_android_SkyOpaqueNative_invoke(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    operation: JString<'_>,
    payload: JString<'_>,
) -> jstring {
    let parsed = (|| -> Result<(String, String), String> {
        let operation: String = env
            .get_string(&operation)
            .map_err(|_| "opaque_jni_operation_invalid".to_string())?
            .into();
        let payload: String = env
            .get_string(&payload)
            .map_err(|_| "opaque_jni_payload_invalid".to_string())?
            .into();
        if payload.len() > 2_100_000 {
            return Err("opaque_request_too_large".into());
        }
        Ok((operation, payload))
    })();

    let result = match parsed {
        Ok((operation, payload)) => catch_unwind(AssertUnwindSafe(|| dispatch(&operation, &payload)))
            .map_err(|_| "opaque_native_panic".to_string())
            .and_then(|value| value),
        Err(error) => Err(error),
    };

    let response = match result {
        Ok(json) => json,
        Err(error) => error_json(error),
    };
    env.new_string(response)
        .map(|value| value.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

#[cfg(test)]
mod tests {
    use super::*;
    use opaque_ke::{CredentialFinalization, RegistrationRequest};
    use sha2::Sha512;

    #[test]
    fn native_registration_and_login_match_opaque_server() {
        let password = "sky-interoperability-test-password";
        let server_setup = ServerSetup::<SkyCipherSuite>::new(&mut RandOsRng);
        let user_id = b"native-opaque-interop-user";

        let client_start = ClientRegistration::<SkyCipherSuite>::start(
            &mut RandOsRng,
            password.as_bytes(),
        )
        .expect("client registration start");
        let registration_start = ServerRegistration::<SkyCipherSuite>::start(
            &server_setup,
            RegistrationRequest::<SkyCipherSuite>::deserialize(
                &client_start.message.serialize(),
            )
            .expect("registration request"),
            user_id,
        )
        .expect("server registration start");
        let ksf = sky_ksf().expect("SKY Argon2 KSF");
        let client_finish = client_start
            .state
            .finish(
                &mut RandOsRng,
                password.as_bytes(),
                registration_start.message,
                ClientRegistrationFinishParameters::new(no_identifiers(), Some(&ksf)),
            )
            .expect("client registration finish");
        let registration_record = ServerRegistration::<SkyCipherSuite>::deserialize(
            &client_finish.message.serialize(),
        )
        .expect("registration record");

        let client_login = ClientLogin::<SkyCipherSuite>::start(
            &mut RandOsRng,
            password.as_bytes(),
        )
        .expect("client login start");
        let server_login = ServerLogin::<SkyCipherSuite>::start(
            &mut RandOsRng,
            &server_setup,
            Some(registration_record),
            CredentialRequest::<SkyCipherSuite>::deserialize(&client_login.message.serialize())
                .expect("credential request"),
            user_id,
            ServerLoginParameters {
                identifiers: no_identifiers(),
                context: None,
            },
        )
        .expect("server login start");
        let client_login_finish = client_login
            .state
            .finish(
                &mut RandOsRng,
                password.as_bytes(),
                server_login.message,
                ClientLoginFinishParameters::new(None, no_identifiers(), Some(&ksf)),
            )
            .expect("client login finish");
        let server_login_finish = server_login
            .state
            .finish(
                CredentialFinalization::deserialize(&client_login_finish.message.serialize())
                    .expect("credential finalization"),
                ServerLoginParameters {
                    identifiers: no_identifiers(),
                    context: None,
                },
            )
            .expect("server login finish");

        assert_eq!(
            client_login_finish.session_key.as_slice(),
            server_login_finish.session_key.as_slice(),
            "OPAQUE client and server session keys must match"
        );
        assert_eq!(
            client_finish.export_key.as_slice(),
            client_login_finish.export_key.as_slice(),
            "OPAQUE export key must be stable across registration and login"
        );
    }

    #[test]
    fn server_public_key_uses_the_expected_wire_encoding() {
        let setup = ServerSetup::<SkyCipherSuite>::new(&mut RandOsRng);
        let key = encode(setup.keypair().public().serialize());
        assert!(!key.is_empty());
        assert!(decode(&key, "server_public_key").is_ok());
    }
}
