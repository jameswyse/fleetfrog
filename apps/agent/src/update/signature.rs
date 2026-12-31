use aws_lc_rs::digest;
use aws_lc_rs::signature::{ED25519, ML_DSA_87, UnparsedPublicKey};
use base64::Engine;

use crate::hub::tls::from_pem;

pub struct ReleaseKeys<'a> {
    pub ed25519: &'a str,
    pub ml_dsa_87: Option<&'a str>,
}

pub const RELEASE_KEYS: ReleaseKeys = ReleaseKeys {
    ed25519: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEsrE7jwC7DdJ4pIDehO+UYjB5F4GRznUVT8S4iHmse",
    ml_dsa_87: carried(include_str!("release-key.ml-dsa-87.pem")),
};

const fn carried(key: &str) -> Option<&str> {
    if key.is_empty() { None } else { Some(key) }
}

/// The namespace releases are signed in, so a signature the key makes for anything else can't
/// pass for a release's.
pub const NAMESPACE: &str = "fleetfrog-release";

const KEY_TYPE: &[u8] = b"ssh-ed25519";
const MAGIC: &[u8] = b"SSHSIG";
const BEGIN: &str = "-----BEGIN SSH SIGNATURE-----";
const END: &str = "-----END SSH SIGNATURE-----";

/// Reads the big-endian lengths and length-prefixed strings SSH encodes its data with.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(count)?;

        self.0 = rest;
        Some(taken)
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_be_bytes(self.take(4)?.try_into().ok()?))
    }

    fn string(&mut self) -> Option<&'a [u8]> {
        let length = self.u32()?;

        self.take(usize::try_from(length).ok()?)
    }

    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

fn put_string(out: &mut Vec<u8>, bytes: &[u8]) {
    let length = u32::try_from(bytes.len()).expect("a signed field fits a 32-bit length");

    out.extend_from_slice(&length.to_be_bytes());
    out.extend_from_slice(bytes);
}

/// The ed25519 key a blob of `string "ssh-ed25519" || string key` holds.
fn ed25519_key(blob: &[u8]) -> Option<&[u8]> {
    let mut reader = Reader(blob);

    (reader.string()? == KEY_TYPE)
        .then(|| reader.string())
        .flatten()
        .filter(|key| key.len() == 32 && reader.is_empty())
}

/// The key blob of a public key line such as `ssh-ed25519 AAAA... comment`.
fn public_key_blob(line: &str) -> Option<Vec<u8>> {
    let mut fields = line.split_whitespace();

    if fields.next()?.as_bytes() != KEY_TYPE {
        return None;
    }

    let blob = base64::engine::general_purpose::STANDARD
        .decode(fields.next()?)
        .ok()?;

    ed25519_key(&blob).is_some().then_some(blob)
}

impl ReleaseKeys<'_> {
    pub fn verify(
        &self,
        message: &[u8],
        openssh_signature: &[u8],
        ml_dsa_signature: Option<&[u8]>,
    ) -> Result<(), &'static str> {
        verify_openssh(
            self.ed25519,
            message,
            &String::from_utf8_lossy(openssh_signature),
        )?;

        match self.ml_dsa_87 {
            Some(key) => verify_ml_dsa(key, message, ml_dsa_signature.ok_or("one is missing")?),
            None => Ok(()),
        }
    }
}

fn verify_ml_dsa(public_key: &str, message: &[u8], signature: &[u8]) -> Result<(), &'static str> {
    let key = from_pem(public_key).ok_or("the ML-DSA release key can't be read")?;

    UnparsedPublicKey::new(&ML_DSA_87, key)
        .verify(message, signature)
        .map_err(|_| "the ML-DSA signature doesn't match the checksums")
}

fn verify_openssh(public_key: &str, message: &[u8], armored: &str) -> Result<(), &'static str> {
    let expected_blob =
        public_key_blob(public_key).ok_or("the release key isn't an ed25519 key")?;
    let encoded: String = armored
        .trim()
        .strip_prefix(BEGIN)
        .and_then(|rest| rest.strip_suffix(END))
        .ok_or("it isn't an SSH signature")?
        .split_whitespace()
        .collect();
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "it isn't an SSH signature")?;
    let mut reader = Reader(&decoded);
    let malformed = "it's malformed";

    if reader.take(MAGIC.len()) != Some(MAGIC) || reader.u32() != Some(1) {
        return Err("it isn't a version 1 SSH signature");
    }

    let key_blob = reader.string().ok_or(malformed)?;
    let namespace = reader.string().ok_or(malformed)?;
    let reserved = reader.string().ok_or(malformed)?;
    let hash_algorithm = reader.string().ok_or(malformed)?;
    let signature_blob = reader.string().ok_or(malformed)?;

    if !reader.is_empty() {
        return Err(malformed);
    }

    if key_blob != expected_blob {
        return Err("it was made by another key");
    }

    if namespace != NAMESPACE.as_bytes() {
        return Err("it was made for something other than a release");
    }

    let hash = match hash_algorithm {
        b"sha512" => digest::digest(&digest::SHA512, message),
        b"sha256" => digest::digest(&digest::SHA256, message),
        _ => return Err("it uses a hash it shouldn't"),
    };
    let mut signature = Reader(signature_blob);

    if signature.string() != Some(KEY_TYPE) {
        return Err("it isn't an ed25519 signature");
    }

    let signature = signature
        .string()
        .filter(|bytes| bytes.len() == 64 && signature.is_empty())
        .ok_or(malformed)?;
    let mut signed = MAGIC.to_vec();

    put_string(&mut signed, namespace);
    put_string(&mut signed, reserved);
    put_string(&mut signed, hash_algorithm);
    put_string(&mut signed, hash.as_ref());

    let key = ed25519_key(key_blob).ok_or(malformed)?;

    UnparsedPublicKey::new(&ED25519, key)
        .verify(&signed, signature)
        .map_err(|_| "it doesn't match the checksums")
}

#[cfg(test)]
mod tests {
    use aws_lc_rs::signature::ParsedPublicKey;

    use super::*;

    // Made with a throwaway key: `ssh-keygen -t ed25519 -f key`, then
    // `ssh-keygen -Y sign -f key -n <namespace> message`.
    const KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGcIJ+7pcyTywwGGCQzJjs3tI5KzIpSKG1UVG5fpDNz3 test";
    const MESSAGE: &[u8] = b"abc123  fleetfrog-linux-x86_64\n";
    const SIGNATURE: &str = "-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgZwgn7ulzJPLDAYYJDMmOze0jkr
MilIobVRUbl+kM3PcAAAARZmxlZXRmcm9nLXJlbGVhc2UAAAAAAAAABnNoYTUxMgAAAFMA
AAALc3NoLWVkMjU1MTkAAABA8wgQn/z/5Pi+sAGg25o4o75A6p6RdDMHFr8hQsHNhfMkQ0
Wua2iqGfr+H7PCo8T6RZL8bmuOFLUTQevsKte8Cw==
-----END SSH SIGNATURE-----
";
    /// The same key's signature over the same message in the `file` namespace.
    const OTHER_NAMESPACE: &str = "-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgZwgn7ulzJPLDAYYJDMmOze0jkr
MilIobVRUbl+kM3PcAAAAEZmlsZQAAAAAAAAAGc2hhNTEyAAAAUwAAAAtzc2gtZWQyNTUx
OQAAAEDU3kQUu5j5Nrzo34V2gYvNCbuwhPXBWeqW2UMUsqDcDHg9keJIEiGxZELe1obKLm
CHqjQS1rq7svSinz0mrGIM
-----END SSH SIGNATURE-----
";
    /// Another throwaway key's signature over the same message in the release namespace.
    const OTHER_KEY: &str = "-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgCGlOeqa+y3VS2hNwbjR4Xx0TPm
w9YAC4czVPeaCz/fMAAAARZmxlZXRmcm9nLXJlbGVhc2UAAAAAAAAABnNoYTUxMgAAAFMA
AAALc3NoLWVkMjU1MTkAAABAN+HQsd/iAbpY79+wb3D0XucuOhalClCvtRvmgjKxmF6BDW
HurwnJXc4/ceN5tyq58gcL0PZVYHzHZ9m0bJG9Cw==
-----END SSH SIGNATURE-----
";

    const ML_DSA_KEY: &str = include_str!("test-release/key.pem");
    const ML_DSA_SIGNATURE: &[u8] = include_bytes!("test-release/SHA256SUMS.ml-dsa-87.sig");
    const BOTH_KEYS: ReleaseKeys = ReleaseKeys {
        ed25519: KEY,
        ml_dsa_87: Some(ML_DSA_KEY),
    };

    #[test]
    fn needs_both_signatures_once_the_agent_carries_both_keys() {
        let ed25519 = SIGNATURE.as_bytes();

        assert_eq!(
            BOTH_KEYS.verify(MESSAGE, ed25519, Some(ML_DSA_SIGNATURE)),
            Ok(())
        );
        assert_eq!(
            BOTH_KEYS.verify(MESSAGE, ed25519, None),
            Err("one is missing")
        );
        assert_eq!(
            BOTH_KEYS.verify(MESSAGE, OTHER_KEY.as_bytes(), Some(ML_DSA_SIGNATURE)),
            Err("it was made by another key")
        );
    }

    #[test]
    fn rejects_an_ml_dsa_signature_that_does_not_match() {
        let mismatched = Err("the ML-DSA signature doesn't match the checksums");
        let mut garbled = ML_DSA_SIGNATURE.to_vec();
        garbled[2000] ^= 1;

        assert_eq!(verify_ml_dsa(ML_DSA_KEY, MESSAGE, ML_DSA_SIGNATURE), Ok(()));
        assert_eq!(
            verify_ml_dsa(
                ML_DSA_KEY,
                b"abc124  fleetfrog-linux-x86_64\n",
                ML_DSA_SIGNATURE
            ),
            mismatched
        );
        assert_eq!(verify_ml_dsa(ML_DSA_KEY, MESSAGE, &garbled), mismatched);
        assert_eq!(verify_ml_dsa(ML_DSA_KEY, MESSAGE, b""), mismatched);
        assert_eq!(
            verify_ml_dsa(
                include_str!("test-release/other-key.pem"),
                MESSAGE,
                ML_DSA_SIGNATURE
            ),
            mismatched
        );
    }

    #[test]
    fn needs_only_the_ed25519_signature_until_the_agent_carries_an_ml_dsa_key() {
        let keys = ReleaseKeys {
            ed25519: KEY,
            ml_dsa_87: carried(""),
        };

        assert_eq!(keys.verify(MESSAGE, SIGNATURE.as_bytes(), None), Ok(()));
    }

    #[test]
    fn carries_a_readable_ml_dsa_key_or_none() {
        if let Some(key) = RELEASE_KEYS.ml_dsa_87 {
            let der = from_pem(key).unwrap();

            assert!(ParsedPublicKey::new(&ML_DSA_87, der).is_ok());
        }
    }

    #[test]
    fn accepts_the_keys_signature() {
        assert_eq!(verify_openssh(KEY, MESSAGE, SIGNATURE), Ok(()));
    }

    #[test]
    fn rejects_a_changed_message() {
        assert_eq!(
            verify_openssh(KEY, b"abc124  fleetfrog-linux-x86_64\n", SIGNATURE),
            Err("it doesn't match the checksums")
        );
    }

    #[test]
    fn rejects_a_signature_for_another_namespace() {
        assert_eq!(
            verify_openssh(KEY, MESSAGE, OTHER_NAMESPACE),
            Err("it was made for something other than a release")
        );
    }

    #[test]
    fn rejects_a_signature_from_another_key() {
        assert_eq!(
            verify_openssh(KEY, MESSAGE, OTHER_KEY),
            Err("it was made by another key")
        );
        assert_eq!(
            verify_openssh(RELEASE_KEYS.ed25519, MESSAGE, SIGNATURE),
            Err("it was made by another key")
        );
    }

    #[test]
    fn rejects_garbled_armor() {
        let garbled = SIGNATURE.replace("Wua2iqGfr", "Wua2iqGfs");

        assert_eq!(
            verify_openssh(KEY, MESSAGE, &garbled),
            Err("it doesn't match the checksums")
        );
        assert!(verify_openssh(KEY, MESSAGE, &SIGNATURE.replace("BEGIN SSH", "BEGIN")).is_err());
        assert!(verify_openssh(KEY, MESSAGE, &SIGNATURE[..SIGNATURE.len() / 2]).is_err());
        assert!(verify_openssh(KEY, MESSAGE, "").is_err());
    }

    #[test]
    fn reads_the_release_key() {
        assert!(public_key_blob(RELEASE_KEYS.ed25519).is_some());
    }

    #[test]
    fn carries_the_install_scripts_key() {
        let script = include_str!("../../../../scripts/release/install.sh");

        assert!(script.contains(&format!("\nrelease_key=\"{}\"\n", RELEASE_KEYS.ed25519)));
    }
}
