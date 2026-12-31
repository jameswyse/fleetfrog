use std::fs::File;
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::PathBuf;

use serde::Deserialize;
use url::{Host, Url};

use super::server::{Unavailable, ask, check, decode};
use crate::hub::tls;
use crate::installed_programs::{find_installed, is_version};
use crate::paths;

const LARGEST_SERVER_FILE: u64 = 64 * 1024;

#[derive(Deserialize)]
pub struct PrintedAddress {
    url: String,
    connect: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunningServer {
    origin: String,
    #[serde(default)]
    server_version: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Identity {
    environment_id: String,
}

pub fn data_folder() -> String {
    paths::env("T3CODE_HOME").unwrap_or_else(|| paths::join(&paths::home(), ".t3"))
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

fn open_private_file(path: &str) -> Option<File> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let metadata = file.metadata().ok()?;
    let user = unsafe { libc::geteuid() };
    let is_private = metadata.is_file() && metadata.uid() == user && metadata.mode() & 0o022 == 0;

    is_private.then_some(file)
}

fn read_running_server(data: &str) -> Option<RunningServer> {
    let mut contents = Vec::new();

    open_private_file(&paths::join(data, "userdata/server-runtime.json"))?
        .take(LARGEST_SERVER_FILE)
        .read_to_end(&mut contents)
        .ok()?;

    serde_json::from_slice(&contents).ok()
}

fn find_running_version(data: &str) -> Option<PathBuf> {
    let server = read_running_server(data)?;
    let version = server
        .server_version
        .as_str()
        .filter(|version| is_version(version))?;
    let program = paths::join(data, &format!("runtime/versions/{version}/t3"));

    open_private_file(&program).map(|_| program.into())
}

pub fn find_program() -> Option<PathBuf> {
    find_running_version(&data_folder()).or_else(|| find_installed("t3"))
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

pub async fn find_address(printed: PrintedAddress, data: &str) -> Result<Url, Unavailable> {
    let url = Url::parse(&printed.url).map_err(|_| Unavailable::Unrecognised)?;

    if !printed.connect {
        return loopback(url).ok_or(Unavailable::NoLocalAddress);
    }

    if url.scheme() != "https" {
        return Err(Unavailable::Unrecognised);
    }

    let local = read_running_server(data)
        .and_then(|server| loopback(Url::parse(&server.origin).ok()?))
        .ok_or(Unavailable::NoLocalAddress)?;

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

    use serde_json::json;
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

    fn set_mode(path: &str, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    fn data_with(contents: &str) -> (Sandbox, String) {
        let home = Sandbox::new();
        let file = home.path("userdata/server-runtime.json");

        std::fs::create_dir(home.path("userdata")).unwrap();
        std::fs::write(&file, contents).unwrap();
        set_mode(&file, 0o600);
        (home, file)
    }

    fn origin(home: &Sandbox) -> Option<String> {
        read_running_server(&home.path("")).map(|server| server.origin)
    }

    #[test]
    fn trusts_only_a_private_file_of_this_user() {
        let (home, file) = data_with(r#"{"pid":1,"origin":"http://127.0.0.1:3773"}"#);
        let moved = home.path("moved.json");

        assert_eq!(origin(&home).as_deref(), Some("http://127.0.0.1:3773"));

        for writable in [0o620, 0o602] {
            set_mode(&file, writable);
            assert_eq!(origin(&home), None);
        }

        set_mode(&file, 0o600);

        for contents in ["", "{}"] {
            std::fs::write(&file, contents).unwrap();
            assert_eq!(origin(&home), None, "{contents}");
        }

        std::fs::write(
            &file,
            r#"{"origin":"http://127.0.0.1:3773","serverVersion":7}"#,
        )
        .unwrap();
        assert_eq!(origin(&home).as_deref(), Some("http://127.0.0.1:3773"));
        assert_eq!(find_running_version(&home.path("")), None);
        std::fs::rename(&file, &moved).unwrap();
        assert_eq!(origin(&home), None);
        symlink(&moved, &file).unwrap();
        assert_eq!(origin(&home), None);
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir(&file).unwrap();
        assert_eq!(origin(&home), None);
    }

    #[test]
    fn runs_the_version_the_server_runs_only_when_its_program_is_private() {
        let (home, file) =
            data_with(r#"{"origin":"http://127.0.0.1:3773","serverVersion":"0.1.19-nightly.2"}"#);
        let data = home.path("");
        let program = home.path("runtime/versions/0.1.19-nightly.2/t3");
        let elsewhere = home.path("runtime/t3");

        assert_eq!(find_running_version(&data), None);
        std::fs::create_dir_all(home.path("runtime/versions/0.1.19-nightly.2")).unwrap();
        std::fs::write(&program, "").unwrap();
        set_mode(&program, 0o755);
        assert_eq!(find_running_version(&data), Some(program.clone().into()));

        for writable in [0o775, 0o757] {
            set_mode(&program, writable);
            assert_eq!(find_running_version(&data), None);
        }

        std::fs::rename(&program, &elsewhere).unwrap();
        set_mode(&elsewhere, 0o755);
        symlink(&elsewhere, &program).unwrap();
        assert_eq!(find_running_version(&data), None);

        for version in ["..", "../../runtime", "/", ""] {
            let contents = json!({"origin": "http://127.0.0.1:3773", "serverVersion": version});

            std::fs::write(&file, contents.to_string()).unwrap();
            assert_eq!(find_running_version(&data), None, "{version}");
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
