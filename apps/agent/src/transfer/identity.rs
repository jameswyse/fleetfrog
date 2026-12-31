use ::aws_lc_rs::signature::{ML_DSA_65_SIGNING, PqdsaKeyPair};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rcgen::{
    BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa, Issuer, KeyPair,
    KeyUsagePurpose, PKCS_ED25519, PKCS_ML_DSA_65,
};
use rustls::{
    ClientConfig, RootCertStore, ServerConfig,
    client::{Resumption, verify_server_name},
    crypto::{
        CryptoProvider,
        aws_lc_rs::{self, kx_group::X25519MLKEM768},
    },
    pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName},
    server::{ParsedCertificate, WebPkiClientVerifier},
};
use serde::{Deserialize, Serialize};
use std::{io, sync::Arc};
use tokio_rustls::{TlsAcceptor, TlsConnector};

use crate::http::{Io, Stream};

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Identity {
    pub machine: String,
    root: String,
    cert: String,
    key: String,
}

fn name(id: &str) -> String {
    format!("{id}.fleetfrog.invalid")
}

const ED25519_CODE: &str = "fft1_";
const ML_DSA_CODE: &str = "fft2_";

pub fn create_code() -> Result<String, String> {
    let seed = PqdsaKeyPair::generate(&ML_DSA_65_SIGNING)
        .and_then(|key| key.seed())
        .map_err(|e| e.to_string())?;
    let seed = seed.as_ref();
    Ok(format!(
        "{ML_DSA_CODE}{}",
        URL_SAFE_NO_PAD.encode([seed, &checksum(seed)].concat())
    ))
}

fn checksum(seed: &[u8]) -> [u8; 4] {
    let digest = ::aws_lc_rs::digest::digest(&::aws_lc_rs::digest::SHA256, seed);
    *digest.as_ref().first_chunk().unwrap()
}

fn group_key(code: &str) -> Option<KeyPair> {
    let decode = |key| URL_SAFE_NO_PAD.decode(key).ok();
    let (key, algorithm) = if let Some(code) = code.strip_prefix(ML_DSA_CODE) {
        let code = decode(code)?;
        let (seed, check) = code.split_last_chunk()?;
        if *check != checksum(seed) {
            return None;
        }
        let key = PqdsaKeyPair::from_seed(&ML_DSA_65_SIGNING, seed).ok()?;
        (key.to_pkcs8v1().ok()?.as_ref().to_vec(), &PKCS_ML_DSA_65)
    } else {
        (decode(code.strip_prefix(ED25519_CODE)?)?, &PKCS_ED25519)
    };
    KeyPair::from_pkcs8_der_and_sign_algo(&PrivatePkcs8KeyDer::from(key), algorithm).ok()
}

impl Identity {
    pub fn join(machine: String, code: &str) -> Result<Self, String> {
        let signing = group_key(code)
            .ok_or("That code didn't work. Copy the current code from a linked machine.")?;
        let mut ca = CertificateParams::default();
        ca.distinguished_name
            .push(DnType::CommonName, "FleetFrog transfers");
        ca.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
        ca.key_usages = vec![KeyUsagePurpose::KeyCertSign];
        let root = ca.self_signed(&signing).map_err(|e| e.to_string())?;
        let key = KeyPair::generate_for(signing.algorithm()).map_err(|e| e.to_string())?;
        let mut leaf = CertificateParams::new(vec![name(&machine)]).map_err(|e| e.to_string())?;
        leaf.key_usages = vec![KeyUsagePurpose::DigitalSignature];
        leaf.extended_key_usages = vec![
            ExtendedKeyUsagePurpose::ClientAuth,
            ExtendedKeyUsagePurpose::ServerAuth,
        ];
        let cert = leaf
            .signed_by(&key, &Issuer::new(ca, signing))
            .map_err(|e| e.to_string())?;
        Ok(Self {
            machine,
            root: URL_SAFE_NO_PAD.encode(root.der()),
            cert: URL_SAFE_NO_PAD.encode(cert.der()),
            key: URL_SAFE_NO_PAD.encode(key.serialize_der()),
        })
    }

    pub fn group(&self) -> Option<String> {
        let root = CertificateDer::from(URL_SAFE_NO_PAD.decode(&self.root).ok()?);
        let mut roots = RootCertStore::empty();
        roots.add(root).ok()?;
        let key = &roots.roots.first()?.subject_public_key_info;
        let digest = ::aws_lc_rs::digest::digest(&::aws_lc_rs::digest::SHA256, key);

        Some(URL_SAFE_NO_PAD.encode(digest))
    }

    pub async fn connect(
        &self,
        io: impl Io + 'static,
        peer: &str,
        send: bool,
    ) -> io::Result<Stream> {
        let decode = |text: &str| URL_SAFE_NO_PAD.decode(text).map_err(io::Error::other);
        let mut roots = RootCertStore::empty();
        roots
            .add(CertificateDer::from(decode(&self.root)?))
            .map_err(io::Error::other)?;
        let cert = vec![CertificateDer::from(decode(&self.cert)?)];
        let key = PrivatePkcs8KeyDer::from(decode(&self.key)?).into();
        let server = ServerName::try_from(name(peer)).map_err(io::Error::other)?;
        let versions = &[&rustls::version::TLS13];
        let provider = Arc::new(CryptoProvider {
            kx_groups: vec![X25519MLKEM768],
            ..aws_lc_rs::default_provider()
        });
        if send {
            let mut config = ClientConfig::builder_with_provider(provider)
                .with_protocol_versions(versions)
                .map_err(io::Error::other)?
                .with_root_certificates(roots)
                .with_client_auth_cert(cert, key)
                .map_err(io::Error::other)?;
            config.resumption = Resumption::disabled();
            config.enable_sni = false;
            config.alpn_protocols = vec![b"fleetfrog-files/1".to_vec()];
            let stream = TlsConnector::from(Arc::new(config))
                .connect(server, io)
                .await?;
            Ok(Box::pin(stream))
        } else {
            let verifier =
                WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider.clone())
                    .build()
                    .map_err(io::Error::other)?;
            let mut config = ServerConfig::builder_with_provider(provider)
                .with_protocol_versions(versions)
                .map_err(io::Error::other)?
                .with_client_cert_verifier(verifier)
                .with_single_cert(cert, key)
                .map_err(io::Error::other)?;
            config.send_tls13_tickets = 0;
            config.alpn_protocols = vec![b"fleetfrog-files/1".to_vec()];
            let stream = TlsAcceptor::from(Arc::new(config)).accept(io).await?;
            let leaf = stream
                .get_ref()
                .1
                .peer_certificates()
                .and_then(|certs| certs.first())
                .ok_or_else(|| io::Error::other("Missing sending machine certificate"))?;
            verify_server_name(
                &ParsedCertificate::try_from(leaf).map_err(io::Error::other)?,
                &server,
            )
            .map_err(io::Error::other)?;
            Ok(Box::pin(stream))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn machines_linked_with_one_code_report_the_same_group() {
        let (current, other) = (create_code().unwrap(), create_code().unwrap());
        let old = KeyPair::generate_for(&PKCS_ED25519).unwrap();
        let old = format!(
            "{ED25519_CODE}{}",
            URL_SAFE_NO_PAD.encode(old.serialize_der())
        );
        let group = |machine: &str, code| {
            let identity = Identity::join(machine.into(), code).unwrap();

            identity.group().unwrap()
        };

        for code in [&current, &old] {
            assert_eq!(group("orchard", code), group("pond", code));
            assert_ne!(group("orchard", code), group("orchard", &other));
        }
    }

    #[tokio::test]
    async fn both_members_check_the_group_and_expected_machine() {
        let code = create_code().unwrap();
        let a = Identity::join("from".into(), &code).unwrap();
        let b = Identity::join("to".into(), &code).unwrap();
        for (from, to) in [("from", "to"), ("other", "to"), ("from", "other")] {
            let (l, r) = tokio::io::duplex(65536);
            let (client, server) = tokio::join!(a.connect(l, to, true), b.connect(r, from, false));
            assert_eq!(
                client.is_ok() && server.is_ok(),
                from == "from" && to == "to"
            );
        }
        let other = Identity::join("to".into(), &create_code().unwrap()).unwrap();
        let (l, r) = tokio::io::duplex(65536);
        let (client, server) =
            tokio::join!(a.connect(l, "to", true), other.connect(r, "from", false));
        assert!(client.is_err() && server.is_err());
    }

    #[tokio::test]
    async fn a_connection_without_a_quantum_safe_key_exchange_is_refused() {
        let identity = Identity::join("to".into(), &create_code().unwrap()).unwrap();
        let provider = CryptoProvider {
            kx_groups: vec![aws_lc_rs::kx_group::X25519],
            ..aws_lc_rs::default_provider()
        };
        let config = ClientConfig::builder_with_provider(Arc::new(provider))
            .with_protocol_versions(&[&rustls::version::TLS13])
            .unwrap()
            .with_root_certificates(RootCertStore::empty())
            .with_no_client_auth();
        let (l, r) = tokio::io::duplex(65536);
        let (client, server) = tokio::join!(
            TlsConnector::from(Arc::new(config))
                .connect(ServerName::try_from(name("to")).unwrap(), l),
            identity.connect(r, "from", false)
        );
        assert!(client.is_err());
        assert!(format!("{:?}", server.err().unwrap()).contains("NoKxGroupsInCommon"));
    }

    #[test]
    fn a_code_with_one_wrong_character_is_refused() {
        let code = create_code().unwrap();
        for at in ML_DSA_CODE.len()..code.len() {
            let mut wrong = code.clone();
            let other = if &code[at..=at] == "A" { "B" } else { "A" };
            wrong.replace_range(at..=at, other);
            assert!(group_key(&wrong).is_none(), "{at}");
        }
        assert!(group_key(&code).is_some());
    }
}
