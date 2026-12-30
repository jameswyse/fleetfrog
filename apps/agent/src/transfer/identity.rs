use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rcgen::{
    BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa, Issuer, KeyPair,
    KeyUsagePurpose, PKCS_ED25519,
};
use rustls::{
    ClientConfig, RootCertStore, ServerConfig,
    client::{Resumption, verify_server_name},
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

pub fn create_code() -> Result<String, String> {
    let key = KeyPair::generate_for(&PKCS_ED25519).map_err(|e| e.to_string())?;
    Ok(format!(
        "fft1_{}",
        URL_SAFE_NO_PAD.encode(key.serialize_der())
    ))
}

impl Identity {
    pub fn join(machine: String, code: &str) -> Result<Self, String> {
        let invalid = "Enter the complete transfer group code.";
        let key = URL_SAFE_NO_PAD
            .decode(code.strip_prefix("fft1_").ok_or(invalid)?)
            .map_err(|_| invalid)?;
        let signing =
            KeyPair::from_pkcs8_der_and_sign_algo(&PrivatePkcs8KeyDer::from(key), &PKCS_ED25519)
                .map_err(|_| invalid)?;
        let mut ca = CertificateParams::default();
        ca.distinguished_name
            .push(DnType::CommonName, "FleetFrog transfers");
        ca.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
        ca.key_usages = vec![KeyUsagePurpose::KeyCertSign];
        let root = ca.self_signed(&signing).map_err(|e| e.to_string())?;
        let key = KeyPair::generate_for(&PKCS_ED25519).map_err(|e| e.to_string())?;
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
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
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
}
