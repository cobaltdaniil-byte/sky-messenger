use jni::{
    objects::{GlobalRef, JObject, JValue},
    JavaVM,
};
use openmls_traits::{
    signatures::{Signer, SignerError},
    types::SignatureScheme,
};

/// Calls the already-registered AndroidKeyStore Ed25519 key through a Kotlin
/// callback. The callback owns the opaque account/device handle; Rust never
/// receives or persists private-key material.
pub struct AndroidKeyStoreSigner {
    vm: JavaVM,
    callback: GlobalRef,
}

impl AndroidKeyStoreSigner {
    /// The callback object must expose:
    /// `fun sign(payload: ByteArray): ByteArray`
    pub fn new(env: &mut jni::JNIEnv<'_>, callback: JObject<'_>) -> Result<Self, String> {
        if callback.is_null() {
            return Err("mls_keystore_signer_callback_missing".to_owned());
        }
        let vm = env
            .get_java_vm()
            .map_err(|_| "mls_keystore_signer_vm_unavailable".to_owned())?;
        let callback = env
            .new_global_ref(callback)
            .map_err(|_| "mls_keystore_signer_callback_unavailable".to_owned())?;
        Ok(Self { vm, callback })
    }
}

impl Signer for AndroidKeyStoreSigner {
    fn sign(&self, payload: &[u8]) -> Result<Vec<u8>, SignerError> {
        if payload.is_empty() || payload.len() > 64 * 1024 {
            return Err(SignerError::SigningError);
        }

        let mut env = self
            .vm
            .attach_current_thread()
            .map_err(|_| SignerError::SigningError)?;
        let input = env
            .byte_array_from_slice(payload)
            .map_err(|_| SignerError::SigningError)?;
        let output = match env.call_method(
            self.callback.as_obj(),
            "sign",
            "([B)[B",
            &[JValue::Object(&JObject::from(input))],
        ) {
            Ok(value) => match value.l() {
                Ok(output) => output,
                Err(_) => return Err(SignerError::SigningError),
            },
            Err(_) => {
                // A Kotlin exception must not remain pending on this JNI thread
                // after OpenMLS converts the callback failure to SignerError.
                if env.exception_check().unwrap_or(false) {
                    let _ = env.exception_clear();
                }
                return Err(SignerError::SigningError);
            }
        };
        if output.is_null() {
            return Err(SignerError::SigningError);
        }

        let signature = env
            .convert_byte_array(&jni::objects::JByteArray::from(output))
            .map_err(|_| SignerError::SigningError)?;
        if signature.len() != 64 {
            return Err(SignerError::SigningError);
        }
        Ok(signature)
    }

    fn signature_scheme(&self) -> SignatureScheme {
        SignatureScheme::ED25519
    }
}
