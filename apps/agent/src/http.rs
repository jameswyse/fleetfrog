use std::io::ErrorKind;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
};
use tokio::net::TcpStream;
use url::{Position, Url};

use crate::hub::tls;
use crate::version::AGENT_VERSION;

pub trait Io: AsyncRead + AsyncWrite + Unpin + Send {}

impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

pub type Stream = Pin<Box<dyn Io>>;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a response may go quiet. A slow download fails only once it stops arriving.
const READ_TIMEOUT: Duration = Duration::from_secs(60);
tokio::task_local! {
    pub static RESPONSE_TIMEOUT:Duration;
}
const MAXIMUM_HEAD: usize = 64 * 1024;
/// Well above any release asset, so a runaway response can't use up the machine's memory.
pub const RESPONSE_TOO_LARGE: &str = "The response is too large";
const MAXIMUM_BODY: usize = 64 * 1024 * 1024;
/// GitHub sends a release download through one redirect, to its storage host.
const MAXIMUM_REDIRECTS: usize = 5;

#[derive(Debug, PartialEq, Eq)]
pub enum OpenError {
    Unreachable(String),
    Handshake(String),
}

impl From<OpenError> for String {
    fn from(error: OpenError) -> String {
        match error {
            OpenError::Unreachable(message) | OpenError::Handshake(message) => message,
        }
    }
}

/// Opens a connection to the URL's host, with TLS when `tls` is given.
pub async fn open_stream(
    url: &Url,
    tls: Option<rustls::ClientConfig>,
) -> Result<Stream, OpenError> {
    let host = url
        .host_str()
        .ok_or_else(|| OpenError::Unreachable(format!("{url} has no host")))?
        .to_string();
    let port = url
        .port_or_known_default()
        .ok_or_else(|| OpenError::Unreachable(format!("{url} has no port")))?;
    let bare = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let timed_out = || OpenError::Unreachable(format!("Timed out connecting to {bare}"));
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((bare.as_str(), port)))
        .await
        .map_err(|_| timed_out())?
        .map_err(|error| OpenError::Unreachable(error.to_string()))?;

    let _ = tcp.set_nodelay(true);

    match tls {
        None => Ok(Box::pin(tcp)),
        Some(config) => {
            let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
            let server_name = tls::server_name(&host).map_err(OpenError::Unreachable)?;
            let stream = tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(server_name, tcp))
                .await
                .map_err(|_| timed_out())?
                .map_err(|error| tls_failure(&error))?;

            Ok(Box::pin(stream))
        }
    }
}

fn tls_failure(error: &std::io::Error) -> OpenError {
    let message = describe_tls_error(error);

    match error.kind() {
        ErrorKind::TimedOut
        | ErrorKind::HostUnreachable
        | ErrorKind::NetworkUnreachable
        | ErrorKind::NetworkDown => OpenError::Unreachable(message),
        _ => OpenError::Handshake(message),
    }
}

fn describe_tls_error(error: &std::io::Error) -> String {
    match error.get_ref().and_then(|inner| inner.downcast_ref()) {
        Some(rustls::Error::InvalidMessage(rustls::InvalidMessage::InvalidContentType)) => {
            "The server there doesn't use TLS".into()
        }
        _ => error.to_string(),
    }
}

pub struct Response {
    pub session: Option<String>,
    pub status: u16,
    pub body: Vec<u8>,
}

pub(crate) struct Head {
    pub status: u16,
    headers: Vec<(String, String)>,
}

impl Head {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(found, _)| found.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

/// Fails a read that goes quiet for too long.
async fn in_time<T>(reading: impl Future<Output = std::io::Result<T>>) -> Result<T, String> {
    match tokio::time::timeout(
        RESPONSE_TIMEOUT.try_with(|t| *t).unwrap_or(READ_TIMEOUT),
        reading,
    )
    .await
    {
        Err(_) => Err("The server stopped responding".into()),
        Ok(result) => result.map_err(|error| error.to_string()),
    }
}

/// Sends a request, asking the server to close the connection once it has responded.
async fn send_head(
    url: &Url,
    mut stream: Stream,
    method: &str,
    headers: &[(&str, &str)],
    size: u64,
) -> Result<BufReader<Stream>, String> {
    let host = match url.port() {
        Some(port) => format!("{}:{port}", url.host_str().unwrap_or("")),
        None => url.host_str().unwrap_or("").to_string(),
    };
    let target = &url[Position::BeforePath..Position::AfterQuery];
    let mut head = format!(
        "{method} {target} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: fleetfrog-agent/{AGENT_VERSION}\r\nConnection: close\r\n"
    );

    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }

    if method != "GET" {
        head.push_str(&format!("Content-Length: {}\r\n", size));
    }

    head.push_str("\r\n");
    in_time(async {
        stream.write_all(head.as_bytes()).await?;

        stream.flush().await
    })
    .await?;

    Ok(BufReader::new(stream))
}

pub(crate) async fn send(
    url: &Url,
    tls: Option<rustls::ClientConfig>,
    method: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> Result<BufReader<Stream>, String> {
    send_on(url, open_stream(url, tls).await?, method, headers, body).await
}

pub(crate) async fn send_on(
    url: &Url,
    stream: Stream,
    method: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> Result<BufReader<Stream>, String> {
    let mut reader = send_head(url, stream, method, headers, body.len() as u64).await?;
    in_time(reader.get_mut().write_all(body)).await?;
    in_time(reader.get_mut().flush()).await?;
    Ok(reader)
}

pub async fn upload(
    url: &Url,
    tls: Option<rustls::ClientConfig>,
    mut file: std::fs::File,
    size: u64,
) -> Result<Response, String> {
    const RESUMABLE_BYTES: u64 = 8 * 1024 * 1024;
    if size >= RESUMABLE_BYTES {
        let mut reader = send(url, tls.clone(), "HEAD", &[], &[]).await?;
        let head = read_head(&mut reader).await?;
        if head.status == 200
            && let Some(offset) = head
                .header("Upload-Offset")
                .and_then(|s| s.parse::<u64>().ok())
            && (1..size).contains(&offset)
        {
            let response = upload_from(url, tls.clone(), &mut file, size, offset).await?;
            if response.status != 412 {
                return Ok(response);
            }
        }
    }
    upload_from(url, tls, &mut file, size, 0).await
}

async fn upload_from(
    url: &Url,
    tls: Option<rustls::ClientConfig>,
    file: &mut std::fs::File,
    size: u64,
    offset: u64,
) -> Result<Response, String> {
    use std::io::{Read, Seek, SeekFrom};
    file.seek(SeekFrom::Start(offset))
        .map_err(|_| "Could not seek in the file.")?;
    let value = offset.to_string();
    let headers = [("Upload-Offset", value.as_str())];
    let mut left = size - offset;
    let mut reader = send_head(
        url,
        open_stream(url, tls).await?,
        "PUT",
        if offset == 0 { &[] } else { &headers },
        left,
    )
    .await?;
    let mut buffer = vec![0; 65536];
    while left > 0 {
        let count = left.min(buffer.len() as u64) as usize;
        file.read_exact(&mut buffer[..count])
            .map_err(|_| "Could not read the whole file.")?;
        if let Err(error) = in_time(reader.get_mut().write_all(&buffer[..count])).await {
            if offset > 0 && matches!(read_head(&mut reader).await, Ok(Head { status: 412, .. })) {
                return Ok(Response {
                    status: 412,
                    session: None,
                    body: Vec::new(),
                });
            }
            return Err(error);
        }
        left -= count as u64;
    }
    in_time(reader.get_mut().flush()).await?;
    let head = read_head(&mut reader).await?;
    Ok(Response {
        status: head.status,
        session: None,
        body: read_body(&mut reader, &head).await?,
    })
}

pub async fn download(
    url: &Url,
    tls: Option<rustls::ClientConfig>,
    file: &mut std::fs::File,
    size: u64,
) -> Result<u16, String> {
    let mut reader = send(url, tls, "GET", &[], &[]).await?;
    let head = read_head(&mut reader).await?;
    if head.status == 200 {
        copy_body(&mut reader, &head, file, size).await?;
    }
    Ok(head.status)
}

/// One line of the response's head or chunk framing, without its line ending.
async fn read_line(
    reader: &mut (impl AsyncBufRead + Unpin),
    limit: usize,
) -> Result<String, String> {
    let mut line = Vec::new();

    in_time(
        (&mut *reader)
            .take(limit as u64)
            .read_until(b'\n', &mut line),
    )
    .await?;

    if line.pop() != Some(b'\n') {
        return Err("The server sent a malformed response".into());
    }

    if line.last() == Some(&b'\r') {
        line.pop();
    }

    Ok(String::from_utf8_lossy(&line).into_owned())
}

pub(crate) async fn read_head(reader: &mut (impl AsyncBufRead + Unpin)) -> Result<Head, String> {
    let malformed = || "The server sent a malformed response".to_string();
    let status_line = read_line(reader, MAXIMUM_HEAD).await?;
    let status = status_line
        .split(' ')
        .nth(1)
        .and_then(|code| code.parse().ok())
        .ok_or_else(malformed)?;
    let mut headers = Vec::new();
    let mut remaining = MAXIMUM_HEAD.saturating_sub(status_line.len());

    loop {
        let line = read_line(reader, remaining).await?;

        if line.is_empty() {
            return Ok(Head { status, headers });
        }

        remaining = remaining.saturating_sub(line.len() + 2);

        let (name, value) = line.split_once(':').ok_or_else(malformed)?;

        headers.push((name.trim().to_string(), value.trim().to_string()));
    }
}

async fn read_exactly(
    reader: &mut (impl AsyncBufRead + Unpin),
    body: &mut impl std::io::Write,
    mut length: u64,
    limit: &mut u64,
) -> Result<(), String> {
    if length > *limit {
        return Err(RESPONSE_TOO_LARGE.into());
    }
    *limit -= length;
    while length > 0 {
        let available = in_time(reader.fill_buf()).await?;
        if available.is_empty() {
            return Err("The connection closed before the whole response arrived".into());
        }
        let take = length.min(available.len() as u64) as usize;
        body.write_all(&available[..take])
            .map_err(|_| "Could not write the response.")?;
        reader.consume(take);
        length -= take as u64;
    }
    Ok(())
}

pub(crate) async fn read_body(
    reader: &mut (impl AsyncBufRead + Unpin),
    head: &Head,
) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    copy_body(reader, head, &mut body, MAXIMUM_BODY as u64).await?;
    Ok(body)
}

async fn copy_body(
    reader: &mut (impl AsyncBufRead + Unpin),
    head: &Head,
    body: &mut impl std::io::Write,
    mut limit: u64,
) -> Result<(), String> {
    let malformed = || "The server sent a malformed response".to_string();
    if head
        .header("transfer-encoding")
        .is_some_and(|encoding| encoding.to_ascii_lowercase().contains("chunked"))
    {
        loop {
            let line = read_line(reader, MAXIMUM_HEAD).await?;
            let size = u64::from_str_radix(line.split(';').next().unwrap_or("").trim(), 16)
                .map_err(|_| malformed())?;

            if size == 0 {
                return Ok(());
            }

            read_exactly(reader, body, size, &mut limit).await?;

            if !read_line(reader, 2).await?.is_empty() {
                return Err(malformed());
            }
        }
    }

    if let Some(length) = head.header("content-length") {
        let length = length.parse().map_err(|_| malformed())?;

        read_exactly(reader, body, length, &mut limit).await?;

        return Ok(());
    }

    let mut received = false;
    loop {
        let available = match in_time(reader.fill_buf()).await {
            Ok(available) => available,
            // The server closed without TLS's close notification, which still ends the body here.
            Err(_) if received => return Ok(()),
            Err(error) => return Err(error),
        };

        if available.is_empty() {
            return Ok(());
        }

        if available.len() as u64 > limit {
            return Err(RESPONSE_TOO_LARGE.into());
        }

        let taken = available.len();

        body.write_all(available)
            .map_err(|_| "Could not write the response.")?;
        received = true;
        limit -= taken as u64;
        reader.consume(taken);
    }
}

/// Sends one request and reads its response, whatever its status.
#[cfg(unix)]
pub async fn request(
    url: &Url,
    tls: Option<rustls::ClientConfig>,
    method: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> Result<Response, String> {
    let reader = send(url, tls, method, headers, body).await?;
    read_response(reader).await
}

pub async fn read_response(reader: impl AsyncBufRead + Unpin) -> Result<Response, String> {
    read_limited_response(reader, MAXIMUM_BODY).await
}

pub async fn read_limited_response(
    mut reader: impl AsyncBufRead + Unpin,
    limit: usize,
) -> Result<Response, String> {
    let head = read_head(&mut reader).await?;
    let mut body = Vec::new();
    copy_body(&mut reader, &head, &mut body, limit as u64).await?;

    Ok(Response {
        session: head.header("mcp-session-id").map(str::to_owned),
        status: head.status,
        body,
    })
}

#[derive(Debug)]
pub enum GetError {
    /// The server answered with a status other than success.
    Status(u16),
    Failed(String),
}

impl std::fmt::Display for GetError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GetError::Status(status) => {
                write!(formatter, "The server answered with status {status}")
            }
            GetError::Failed(message) => formatter.write_str(message),
        }
    }
}

/// Where a redirect from `from` leads. Only HTTPS is followed, so a redirect can't take a download
/// off an encrypted connection.
fn redirect_target(from: &Url, location: Option<&str>) -> Result<Url, String> {
    let location = location.ok_or("The server redirected without saying where")?;
    let target = from
        .join(location)
        .map_err(|_| format!("The server redirected to an invalid address: {location}"))?;

    if target.scheme() != "https" {
        return Err(format!(
            "The server redirected to {target}, which isn't HTTPS"
        ));
    }

    Ok(target)
}

/// Downloads a publicly served HTTPS address, following redirects, and returns the body of a
/// successful response.
pub async fn get(url: &Url) -> Result<Vec<u8>, GetError> {
    if url.scheme() != "https" {
        return Err(GetError::Failed(format!("{url} isn't HTTPS")));
    }

    let mut current = url.clone();

    for _ in 0..=MAXIMUM_REDIRECTS {
        let tls = tls::client_config(None).map_err(GetError::Failed)?;
        let mut reader = send(&current, Some(tls), "GET", &[], &[])
            .await
            .map_err(GetError::Failed)?;
        let head = read_head(&mut reader).await.map_err(GetError::Failed)?;

        match head.status {
            200 => {
                return read_body(&mut reader, &head)
                    .await
                    .map_err(GetError::Failed);
            }
            301 | 302 | 303 | 307 | 308 => {
                current =
                    redirect_target(&current, head.header("location")).map_err(GetError::Failed)?;
            }
            status => return Err(GetError::Status(status)),
        }
    }

    Err(GetError::Failed(format!("Too many redirects from {url}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn losing_the_network_during_tls_is_not_a_failed_handshake() {
        let is_failed_handshake =
            |error: std::io::Error| matches!(tls_failure(&error), OpenError::Handshake(_));

        for lost in [
            ErrorKind::TimedOut,
            ErrorKind::HostUnreachable,
            ErrorKind::NetworkUnreachable,
            ErrorKind::NetworkDown,
        ] {
            assert!(!is_failed_handshake(lost.into()), "{lost}");
        }

        assert!(is_failed_handshake(ErrorKind::ConnectionReset.into()));
        assert!(is_failed_handshake(std::io::Error::new(
            ErrorKind::InvalidData,
            rustls::Error::AlertReceived(rustls::AlertDescription::HandshakeFailure),
        )));
    }

    async fn read(response: &[u8]) -> Result<(u16, String), String> {
        let mut reader = BufReader::new(response);
        let head = read_head(&mut reader).await?;
        let body = read_body(&mut reader, &head).await?;

        Ok((head.status, String::from_utf8_lossy(&body).into_owned()))
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn library_uploads_resume_or_restart_when_the_offset_is_stale_or_unsupported() {
        let dir = crate::test_support::Sandbox::new();
        let path = dir.path("sample");
        let mut data = vec![0; 8 * 1024 * 1024];
        data.extend_from_slice(b"tail");
        std::fs::write(&path, &data).unwrap();

        for probe in [
            "200 OK\r\nUpload-Offset: 8388608",
            "200 OK\r\nUpload-Offset: 1",
            "404 Not Found",
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url =
                Url::parse(&format!("http://{}/file", listener.local_addr().unwrap())).unwrap();
            let client = upload(
                &url,
                None,
                std::fs::File::open(&path).unwrap(),
                data.len() as u64,
            );
            let server = async {
                let mut partial = probe.starts_with("200");
                for method in ["HEAD", "PUT", "PUT"] {
                    let (stream, _) = listener.accept().await.unwrap();
                    let mut reader = BufReader::new(stream);
                    let line = read_line(&mut reader, MAXIMUM_HEAD).await.unwrap();
                    assert_eq!(line, format!("{method} /file HTTP/1.1"));
                    let mut headers = Vec::new();
                    loop {
                        let line = read_line(&mut reader, MAXIMUM_HEAD).await.unwrap();
                        if line.is_empty() {
                            break;
                        }
                        let (key, value) = line.split_once(": ").unwrap();
                        headers.push((key.to_string(), value.to_string()));
                    }
                    let head = Head { status: 0, headers };
                    let status = if method == "HEAD" {
                        probe
                    } else if partial && probe.ends_with(": 1") {
                        assert_eq!(head.header("Upload-Offset"), Some("1"));
                        "412 Precondition Failed"
                    } else {
                        let expected = if partial { &data[8388608..] } else { &data[..] };
                        assert_eq!(head.header("Upload-Offset"), partial.then_some("8388608"));
                        assert_eq!(
                            head.header("Content-Length")
                                .unwrap()
                                .parse::<usize>()
                                .unwrap(),
                            expected.len()
                        );
                        let mut body = vec![0; expected.len()];
                        reader.read_exact(&mut body).await.unwrap();
                        assert!(body == expected);
                        if partial {
                            "412 Precondition Failed"
                        } else {
                            "200 OK"
                        }
                    };
                    let reply = format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\n\r\n");
                    reader.get_mut().write_all(reply.as_bytes()).await.unwrap();
                    if method == "PUT" {
                        if !partial {
                            break;
                        }
                        partial = false;
                    }
                }
                Ok::<_, String>(())
            };
            let (result, ()) = tokio::try_join!(client, server).unwrap();
            assert_eq!(result.status, 200);
        }
    }

    #[tokio::test]
    async fn reads_bodies_by_length_in_chunks_and_to_the_end() {
        assert_eq!(
            read(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[]extra").await,
            Ok((200, "[]".into()))
        );
        assert_eq!(
            read(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\n[1,\r\n2;x=y\r\n2]\r\n0\r\n\r\n").await,
            Ok((200, "[1,2]".into()))
        );
        assert_eq!(
            read(b"HTTP/1.1 404 Not Found\r\n\r\nmissing").await,
            Ok((404, "missing".into()))
        );
        assert!(
            read(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort")
                .await
                .is_err()
        );
        assert!(
            read(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n")
                .await
                .is_err()
        );
    }

    #[test]
    fn follows_redirects_only_to_https() {
        let from = Url::parse("https://github.com/owner/repo/releases/download/v1/asset").unwrap();

        assert_eq!(
            redirect_target(&from, Some("https://objects.example.com/a?sig=1"))
                .unwrap()
                .as_str(),
            "https://objects.example.com/a?sig=1"
        );
        assert_eq!(
            redirect_target(&from, Some("../v2/asset"))
                .unwrap()
                .as_str(),
            "https://github.com/owner/repo/releases/download/v2/asset"
        );
        assert!(redirect_target(&from, Some("http://objects.example.com/a")).is_err());
        assert!(redirect_target(&from, None).is_err());
    }
}
