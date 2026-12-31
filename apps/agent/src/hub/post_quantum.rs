use serde::{Deserialize, Serialize};
use url::Url;

use super::{is_secure, tls};
use crate::config::{config_directory, describe_io, read_optional};
use crate::files::replace_private;
use crate::http::{OpenError, Stream, open_stream};
use crate::log;
use crate::paths;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct LearnedCertificate {
    pinned_fingerprint: String,
    post_quantum_fingerprint: String,
}

fn learned_path() -> String {
    paths::join(&config_directory(), "hub-certificate.json")
}

fn pinned_fingerprint(certificate_pem: &str) -> Option<String> {
    tls::from_pem(certificate_pem).map(|der| tls::fingerprint(&der))
}

fn learned_in(path: &str, certificate_pem: &str) -> Option<String> {
    let text = read_optional(path).ok()??;
    let learned: LearnedCertificate = serde_json::from_str(&text).ok()?;

    (Some(learned.pinned_fingerprint) == pinned_fingerprint(certificate_pem))
        .then_some(learned.post_quantum_fingerprint)
}

fn learn_in(
    path: &str,
    certificate_pem: &str,
    post_quantum_fingerprint: &str,
) -> std::io::Result<()> {
    if learned_in(path, certificate_pem).as_deref() == Some(post_quantum_fingerprint) {
        return Ok(());
    }

    let Some(pinned_fingerprint) = pinned_fingerprint(certificate_pem) else {
        return Ok(());
    };
    let json = serde_json::to_string(&LearnedCertificate {
        pinned_fingerprint,
        post_quantum_fingerprint: post_quantum_fingerprint.into(),
    })
    .expect("the certificate encodes as JSON");

    replace_private(path, format!("{json}\n").as_bytes())
}

pub fn learn(certificate_pem: &str, post_quantum_fingerprint: &str) {
    let path = learned_path();

    if let Err(error) = learn_in(&path, certificate_pem, post_quantum_fingerprint) {
        log::warning(
            "Couldn't save the hub's ML-DSA certificate fingerprint",
            format!("{path}: {}", describe_io(&error)),
        );
    }
}

pub async fn open_hub_stream(url: &Url, certificate_pem: Option<&str>) -> Result<Stream, String> {
    if !is_secure(url) {
        return Ok(open_stream(url, None).await?);
    }

    match certificate_pem {
        None => Ok(open_stream(url, Some(tls::client_config(None)?)).await?),
        Some(pinned) => {
            open_pinned(url, pinned, learned_in(&learned_path(), pinned).as_deref()).await
        }
    }
}

async fn open_pinned(
    url: &Url,
    certificate_pem: &str,
    post_quantum_fingerprint: Option<&str>,
) -> Result<Stream, String> {
    let refused = match post_quantum_fingerprint {
        None => None,
        Some(fingerprint) => {
            match open_stream(url, Some(tls::post_quantum_config(fingerprint))).await {
                Err(OpenError::Handshake(refused)) => Some(refused),
                opened => return Ok(opened?),
            }
        }
    };
    let stream = open_stream(url, Some(tls::client_config(Some(certificate_pem))?)).await?;

    if let Some(refused) = refused {
        log::warning(
            "The hub didn't show the ML-DSA certificate it gave this machine, so the agent checked its P-256 certificate instead",
            refused,
        );
    }

    Ok(stream)
}

#[cfg(all(test, unix))]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use rcgen::{CertificateParams, KeyPair, PKCS_ECDSA_P256_SHA256, PKCS_ML_DSA_65};
    use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
    use rustls::server::{ClientHello, ResolvesServerCert};
    use rustls::sign::CertifiedKey;
    use rustls::{ServerConfig, SignatureScheme};
    use tokio::net::TcpListener;

    use super::*;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Shown {
        PostQuantum,
        Pinned,
    }

    fn certificate(algorithm: &'static rcgen::SignatureAlgorithm) -> Arc<CertifiedKey> {
        let key = KeyPair::generate_for(algorithm).unwrap();
        let certificate = CertificateParams::new(vec!["hub.test".into()])
            .unwrap()
            .self_signed(&key)
            .unwrap();

        Arc::new(
            CertifiedKey::from_der(
                vec![CertificateDer::from(certificate.der().to_vec())],
                PrivatePkcs8KeyDer::from(key.serialize_der()).into(),
                &rustls::crypto::aws_lc_rs::default_provider(),
            )
            .unwrap(),
        )
    }

    fn fingerprint_of(certificate: &CertifiedKey) -> String {
        tls::fingerprint(&certificate.cert[0])
    }

    #[derive(Debug)]
    struct Hub {
        pinned: Arc<CertifiedKey>,
        post_quantum: Option<Arc<CertifiedKey>>,
        shown: Mutex<Vec<Shown>>,
    }

    impl ResolvesServerCert for Hub {
        fn resolve(&self, client: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
            let schemes = client.signature_schemes();
            let (shown, certificate) = if schemes.contains(&SignatureScheme::ECDSA_NISTP256_SHA256)
            {
                (Shown::Pinned, Some(self.pinned.clone()))
            } else {
                (Shown::PostQuantum, self.post_quantum.clone())
            };

            self.shown
                .lock()
                .unwrap()
                .extend(certificate.as_ref().map(|_| shown));
            certificate
        }
    }

    async fn start(post_quantum: Option<Arc<CertifiedKey>>) -> (Url, String, Arc<Hub>) {
        let hub = Arc::new(Hub {
            pinned: certificate(&PKCS_ECDSA_P256_SHA256),
            post_quantum,
            shown: Mutex::default(),
        });
        let config = ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_cert_resolver(hub.clone());
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!("wss://{}", listener.local_addr().unwrap())).unwrap();

        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let _ = acceptor.accept(tcp).await;
            }
        });

        let pinned = tls::to_pem(&hub.pinned.cert[0]);

        (url, pinned, hub)
    }

    #[tokio::test]
    async fn checks_only_the_post_quantum_certificate_once_it_is_known() {
        let post_quantum = certificate(&PKCS_ML_DSA_65);
        let learned = fingerprint_of(&post_quantum);
        let (url, pinned, hub) = start(Some(post_quantum)).await;

        open_pinned(&url, &pinned, None).await.unwrap();
        open_pinned(&url, &pinned, Some(&learned)).await.unwrap();

        assert_eq!(
            *hub.shown.lock().unwrap(),
            [Shown::Pinned, Shown::PostQuantum]
        );
    }

    #[tokio::test]
    async fn reaches_a_hub_without_the_post_quantum_certificate_it_learned() {
        let (url, pinned, hub) = start(None).await;
        let learned = fingerprint_of(&certificate(&PKCS_ML_DSA_65));

        open_pinned(&url, &pinned, Some(&learned)).await.unwrap();

        assert_eq!(*hub.shown.lock().unwrap(), [Shown::Pinned]);
    }

    #[tokio::test]
    async fn reaches_a_hub_that_made_another_post_quantum_certificate() {
        let (url, pinned, hub) = start(Some(certificate(&PKCS_ML_DSA_65))).await;
        let learned = fingerprint_of(&certificate(&PKCS_ML_DSA_65));

        open_pinned(&url, &pinned, Some(&learned)).await.unwrap();

        assert_eq!(
            *hub.shown.lock().unwrap(),
            [Shown::PostQuantum, Shown::Pinned]
        );
    }

    #[tokio::test]
    async fn refuses_a_hub_that_shows_neither_certificate() {
        let (url, _, _) = start(Some(certificate(&PKCS_ML_DSA_65))).await;
        let pinned = tls::to_pem(&certificate(&PKCS_ECDSA_P256_SHA256).cert[0]);
        let learned = fingerprint_of(&certificate(&PKCS_ML_DSA_65));

        assert!(open_pinned(&url, &pinned, Some(&learned)).await.is_err());
    }

    #[tokio::test]
    async fn never_falls_back_when_the_hub_does_not_answer() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!("wss://{}", listener.local_addr().unwrap())).unwrap();
        let pinned = tls::to_pem(&certificate(&PKCS_ECDSA_P256_SHA256).cert[0]);
        let accept_without_answering = async {
            let connection = listener.accept().await.unwrap();
            tokio::time::pause();
            connection
        };

        let (opened, _connection) = tokio::join!(
            open_pinned(&url, &pinned, Some("12:34")),
            accept_without_answering
        );
        tokio::time::resume();
        let second_connection =
            tokio::time::timeout(Duration::from_millis(100), listener.accept()).await;

        assert_eq!(
            opened.err().as_deref(),
            Some("Timed out connecting to 127.0.0.1")
        );
        assert!(second_connection.is_err());
    }

    #[tokio::test]
    async fn a_refused_connection_is_not_a_failed_handshake() {
        let closed = std::net::TcpListener::bind("127.0.0.1:0")
            .and_then(|listener| listener.local_addr())
            .unwrap();
        let url = Url::parse(&format!("wss://{closed}")).unwrap();

        assert!(matches!(
            open_stream(&url, Some(tls::post_quantum_config("12:34"))).await,
            Err(OpenError::Unreachable(_))
        ));
    }

    #[test]
    fn remembers_the_certificate_only_for_the_hub_that_gave_it() {
        let sandbox = crate::test_support::Sandbox::new();
        let path = &sandbox.path("hub-certificate.json");
        let hub = tls::to_pem(b"one hub");
        let another = tls::to_pem(b"another hub");

        assert_eq!(learned_in(path, &hub), None);
        learn_in(path, &hub, "12:34").unwrap();
        assert_eq!(learned_in(path, &hub).as_deref(), Some("12:34"));
        assert_eq!(learned_in(path, &another), None);

        learn_in(path, &hub, "56:78").unwrap();
        assert_eq!(learned_in(path, &hub).as_deref(), Some("56:78"));

        std::fs::write(path, "{").unwrap();
        assert_eq!(learned_in(path, &hub), None);
    }
}
