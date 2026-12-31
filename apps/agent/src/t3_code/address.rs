use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

use serde::Deserialize;
use url::{Host, Url};

use super::server::{Unavailable, ask, check, decode};
use crate::hub::tls;
use crate::paths;

const LARGEST_SERVER_FILE: u64 = 64 * 1024;

#[derive(Deserialize)]
pub struct PrintedAddress {
    url: String,
    connect: bool,
}

#[derive(Deserialize)]
struct RunningServer {
    origin: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Identity {
    environment_id: String,
}

pub fn running_server_file() -> String {
    let data = paths::env("T3CODE_HOME").unwrap_or_else(|| paths::join(&paths::home(), ".t3"));

    paths::join(&data, "userdata/server-runtime.json")
}

fn loopback(mut url: Url) -> Option<Url> {
    let is_loopback = match url.host()? {
        Host::Ipv4(address) => address.is_loopback(),
        Host::Ipv6(address) => address.is_loopback(),
        Host::Domain(name) => name == "localhost",
    };

    if !is_loopback || url.scheme() != "http" || !url.username().is_empty() {
        return None;
    }

    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    Some(url)
}

fn read_running_server(path: &str) -> Option<Url> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let metadata = file.metadata().ok()?;
    let user = unsafe { libc::geteuid() };

    if !metadata.is_file() || metadata.uid() != user || metadata.mode() & 0o022 != 0 {
        return None;
    }

    let mut contents = Vec::new();

    file.take(LARGEST_SERVER_FILE)
        .read_to_end(&mut contents)
        .ok()?;

    let RunningServer { origin } = serde_json::from_slice(&contents).ok()?;

    loopback(Url::parse(&origin).ok()?)
}

async fn identify(address: &Url) -> Result<String, Unavailable> {
    let url = address
        .join("/.well-known/t3/environment")
        .expect("the path is a valid relative URL");
    let tls = match url.scheme() {
        "https" => Some(tls::client_config(None).map_err(|_| Unavailable::Failed)?),
        _ => None,
    };
    let response = ask(&url, tls, "GET", &[], &[]).await?;

    decode::<Identity>(&check(response)?).map(|identity| identity.environment_id)
}

pub async fn find_address(
    printed: PrintedAddress,
    running_server_file: &str,
) -> Result<Url, Unavailable> {
    let url = Url::parse(&printed.url).map_err(|_| Unavailable::Unrecognised)?;

    if !printed.connect {
        return loopback(url).ok_or(Unavailable::NoLocalAddress);
    }

    if url.scheme() != "https" {
        return Err(Unavailable::Unrecognised);
    }

    let local = read_running_server(running_server_file).ok_or(Unavailable::NoLocalAddress)?;

    confirm_same_server(&url, local).await
}

async fn confirm_same_server(printed: &Url, local: Url) -> Result<Url, Unavailable> {
    let (expected, found) = tokio::join!(identify(printed), identify(&local));

    if expected.map_err(|_| Unavailable::NoLocalAddress)? != found? {
        return Err(Unavailable::NoLocalAddress);
    }

    Ok(local)
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::{PermissionsExt, symlink};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::test_support::Sandbox;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    async fn server(status: &'static str, body: &'static str) -> Url {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = url(&format!("http://{}", listener.local_addr().unwrap()));

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut request = [0; 4096];
                let size = stream.read(&mut request).await.unwrap();
                let request = String::from_utf8_lossy(&request[..size]).to_lowercase();

                assert!(request.starts_with("get /.well-known/t3/environment "));
                assert!(!request.contains("authorization"));

                let answer = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );

                stream.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        address
    }

    #[test]
    fn accepts_only_plain_http_on_a_loopback_address() {
        for address in [
            "http://127.0.0.1:3773/mcp",
            "http://[::1]:3773/mcp",
            "http://localhost:3773",
        ] {
            let found = loopback(url(address)).unwrap();

            assert_eq!((found.path(), found.port()), ("/", Some(3773)));
        }

        for address in [
            "https://127.0.0.1:3773",
            "http://192.0.2.7:3773",
            "http://0.0.0.0:3773",
            "http://t3.example.com",
            "http://someone@127.0.0.1:3773",
        ] {
            assert_eq!(loopback(url(address)), None, "{address}");
        }
    }

    #[test]
    fn trusts_only_a_private_file_of_this_user() {
        let home = Sandbox::new();
        let file = home.path("server-runtime.json");
        let link = home.path("link.json");
        let mode = |mode| {
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode)).unwrap();
        };

        assert_eq!(read_running_server(&file), None);
        std::fs::write(&file, r#"{"pid":1,"origin":"http://127.0.0.1:3773"}"#).unwrap();
        mode(0o600);
        symlink(&file, &link).unwrap();

        assert_eq!(
            read_running_server(&file),
            Some(url("http://127.0.0.1:3773"))
        );
        assert_eq!(read_running_server(&link), None);
        assert_eq!(read_running_server(&home.path("")), None);

        for writable in [0o620, 0o602] {
            mode(writable);
            assert_eq!(read_running_server(&file), None);
        }

        mode(0o600);

        for contents in ["", "{}", r#"{"origin":"http://192.0.2.7:3773"}"#] {
            std::fs::write(&file, contents).unwrap();
            assert_eq!(read_running_server(&file), None, "{contents}");
        }
    }

    #[tokio::test]
    async fn uses_the_local_server_only_when_it_is_the_printed_one() {
        let printed = server("200 OK", r#"{"environmentId":"orchard"}"#).await;
        let same = server("200 OK", r#"{"environmentId":"orchard"}"#).await;
        let other = server("200 OK", r#"{"environmentId":"vineyard"}"#).await;
        let elsewhere = server("302 Found", r#"{"environmentId":"orchard"}"#).await;

        assert_eq!(
            confirm_same_server(&printed, same.clone()).await,
            Ok(same.clone())
        );
        assert_eq!(
            confirm_same_server(&printed, other).await,
            Err(Unavailable::NoLocalAddress)
        );
        assert!(
            confirm_same_server(&printed, elsewhere.clone())
                .await
                .is_err()
        );
        assert!(confirm_same_server(&elsewhere, same).await.is_err());
    }
}
