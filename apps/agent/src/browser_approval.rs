use std::io;
#[cfg(unix)]
use std::process::{Command, Stdio};
use std::time::Duration;

use aws_lc_rs::digest;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::timeout;
use url::{Url, form_urlencoded};

pub const CALLBACK_PATH: &str = "/fleetfrog/callback";

pub enum Answer {
    Approved { code: String },
    Declined,
}

pub fn nonce() -> String {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .expect("the system has randomness");
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn challenge_for(secret: &str) -> String {
    URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, secret.as_bytes()))
}

#[cfg(unix)]
pub fn open_browser(link: &Url) -> bool {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(program)
        .arg(link.as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .is_ok()
}

#[cfg(windows)]
pub fn open_browser(link: &Url) -> bool {
    use crate::windows_text::wide;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    const LARGEST_ERROR: usize = 32;

    let opened = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            wide("open").as_ptr(),
            wide(link.as_str()).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };

    opened as usize > LARGEST_ERROR
}

pub async fn answer(
    listener: TcpListener,
    hub: &str,
    state: &str,
    reply: &str,
) -> io::Result<Answer> {
    loop {
        let (mut stream, _) = listener.accept().await?;
        let mut data = [0u8; 8192];
        let mut size = 0;
        let request = timeout(Duration::from_secs(5), async {
            while size < data.len() && !data[..size].windows(4).any(|s| s == b"\r\n\r\n") {
                let read = stream.read(&mut data[size..]).await?;
                if read == 0 {
                    break;
                }
                size += read;
            }
            Ok::<(), io::Error>(())
        })
        .await;
        if !matches!(request, Ok(Ok(()))) {
            continue;
        }
        let text = String::from_utf8_lossy(&data[..size]);
        let Some(query) = text
            .strip_prefix("GET ")
            .and_then(|rest| rest.split_once(' '))
            .and_then(|(target, _)| target.strip_prefix(CALLBACK_PATH)?.strip_prefix('?'))
        else {
            continue;
        };
        let params = form_urlencoded::parse(query.as_bytes());
        let get = |key: &str| {
            params
                .clone()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.into_owned())
        };
        if get("state").as_deref() != Some(state) || get("iss").as_deref() != Some(hub) {
            let _ = stream
                .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                .await;
            continue;
        }
        let _ = stream.write_all(reply.as_bytes()).await;

        return Ok(match get("code") {
            Some(code) => Answer::Approved { code },
            None => Answer::Declined,
        });
    }
}
