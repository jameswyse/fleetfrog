use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::time::Utc;

const MAX_RESPONSE: usize = 2 * 1024 * 1024;
const MAX_PAGE: usize = 256 * 1024;
const MAX_LINE: usize = 32 * 1024;
static LAST_READ: Mutex<Option<Instant>> = Mutex::const_new(None);

#[derive(Deserialize, Clone, Debug)]
#[cfg_attr(test, derive(Serialize))]
pub struct Window {
    container: String,
    lines: u16,
    since: Option<String>,
    until: Option<String>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(Deserialize))]
pub struct Page {
    entries: VecDeque<Entry>,
    limited: bool,
    running: bool,
    problem: Option<Problem>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(Deserialize))]
struct Entry {
    at: String,
    text: String,
    stderr: bool,
}

#[derive(Serialize, Debug)]
#[cfg_attr(test, derive(Deserialize))]
enum Problem {
    Denied,
    Missing,
    Unavailable,
    Busy,
    Timeout,
    Invalid,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Inspect {
    id: String,
    config: Config,
    state: State,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Config {
    tty: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct State {
    running: bool,
}

pub async fn read(window: Window) -> Page {
    let result = tokio::time::timeout(Duration::from_secs(5), read_window(window))
        .await
        .unwrap_or(Err(Problem::Timeout));
    result.unwrap_or_else(|problem| Page {
        entries: VecDeque::new(),
        limited: false,
        running: false,
        problem: Some(problem),
    })
}

async fn read_window(window: Window) -> Result<Page, Problem> {
    let mut last = tokio::time::timeout(Duration::from_secs(2), LAST_READ.lock())
        .await
        .map_err(|_| Problem::Busy)?;
    if let Some(previous) = *last {
        tokio::time::sleep(Duration::from_millis(400).saturating_sub(previous.elapsed())).await;
    }
    *last = Some(Instant::now());
    super::control::check_access().map_err(|_| Problem::Denied)?;
    let id = &window.container;
    if id.len() != 64
        || !id.bytes().all(|c| c.is_ascii_hexdigit())
        || !(1..=500).contains(&window.lines)
    {
        return Err(Problem::Invalid);
    }
    let mut path = format!("/containers/{id}/logs?stdout=1&stderr=1&timestamps=1&follow=0");
    if let Some(ref at) = window.since {
        path.push_str(&format!("&since={}", boundary(at, 1)?));
    }
    let mut tail = if window.until.is_some() {
        2000
    } else {
        window.lines
    };
    if let Some(at) = window.until {
        path.push_str(&format!("&until={}", boundary(&at, -1)?));
    }
    let socket = super::socket().await.map_err(|_| Problem::Unavailable)?;
    let inspect: Inspect = serde_json::from_slice(
        &get(&socket, &format!("/containers/{id}/json"))
            .await?
            .ok_or(Problem::Unavailable)?,
    )
    .map_err(|_| Problem::Unavailable)?;
    if inspect.id != *id {
        return Err(Problem::Missing);
    }
    let mut limited = false;
    let body = loop {
        if let Some(body) = get(&socket, &format!("{path}&tail={tail}")).await? {
            break body;
        }
        if tail <= 100 {
            return Err(Problem::Unavailable);
        }
        tail = (tail / 2).max(100);
        limited = true;
    };
    let mut page = decode(&body, inspect.config.tty, usize::from(window.lines))?;
    page.running = inspect.state.running;
    page.limited |=
        limited || window.since.is_some() && page.entries.len() == usize::from(window.lines);
    super::control::check_access().map_err(|_| Problem::Denied)?;
    Ok(page)
}

fn boundary(at: &str, offset: i64) -> Result<String, Problem> {
    let seconds = Utc::parse(at)
        .ok_or(Problem::Invalid)?
        .millis()
        .div_euclid(1000);
    let fraction = at.split_once('.').map_or("", |(_, s)| {
        s.split(['+', '-', 'Z', 'z']).next().unwrap_or("")
    });
    if seconds < 0 || fraction.len() > 9 {
        return Err(Problem::Invalid);
    }
    let nanos = format!("{fraction:0<9}")
        .parse::<i64>()
        .map_err(|_| Problem::Invalid)?
        + offset;
    Ok(format!(
        "{}.{:09}",
        seconds + nanos.div_euclid(1_000_000_000),
        nanos.rem_euclid(1_000_000_000)
    ))
}

async fn get(socket: &str, path: &str) -> Result<Option<Vec<u8>>, Problem> {
    let reader = super::open(socket, "GET", path)
        .await
        .map_err(|_| Problem::Unavailable)?;
    let response = match crate::http::read_limited_response(reader, MAX_RESPONSE).await {
        Ok(response) => response,
        Err(message) if message == crate::http::RESPONSE_TOO_LARGE => return Ok(None),
        Err(_) => return Err(Problem::Unavailable),
    };
    match response.status {
        200 => Ok(Some(response.body)),
        404 => Err(Problem::Missing),
        401 | 403 => Err(Problem::Denied),
        _ => Err(Problem::Unavailable),
    }
}

fn decode(mut body: &[u8], tty: bool, lines: usize) -> Result<Page, Problem> {
    let mut entries = VecDeque::new();
    let mut sizes = VecDeque::new();
    let mut bytes = 128;
    let mut limited = false;
    let mut partial = Vec::new();
    while !body.is_empty() {
        let (stderr, line) = if tty {
            let end = body
                .iter()
                .position(|b| *b == b'\n')
                .map_or(body.len(), |i| i + 1);
            let (line, rest) = body.split_at(end);
            body = rest;
            (false, line)
        } else {
            let (head, rest) = body.split_at_checked(8).ok_or(Problem::Unavailable)?;
            if !matches!(head[0], 1 | 2) {
                return Err(Problem::Unavailable);
            }
            let length = u32::from_be_bytes(head[4..8].try_into().unwrap()) as usize;
            let (line, rest) = rest.split_at_checked(length).ok_or(Problem::Unavailable)?;
            body = rest;
            (head[0] == 2, line)
        };
        let Some(space) = line.iter().position(|b| *b == b' ') else {
            limited = true;
            continue;
        };
        let at = std::str::from_utf8(&line[..space]).map_err(|_| Problem::Unavailable)?;
        if at.len() > 40 || !at.ends_with('Z') || Utc::parse(at).is_none() {
            limited = true;
            continue;
        }
        let data = &line[space + 1..];
        let take = data.len().min(MAX_LINE - partial.len());
        limited |= take < data.len();
        partial.extend_from_slice(&data[..take]);
        if !tty && !data.ends_with(b"\n") && body.first() == Some(&(if stderr { 2 } else { 1 })) {
            continue;
        }
        let text = String::from_utf8_lossy(&partial);
        let text = text.trim_end_matches(['\r', '\n']);
        let end = text.floor_char_boundary(MAX_LINE);
        limited |= end < text.len();
        let entry = Entry {
            at: at.to_owned(),
            stderr,
            text: plain(&text[..end]),
        };
        partial.clear();
        let size = serde_json::to_vec(&entry)
            .map_err(|_| Problem::Unavailable)?
            .len()
            + 1;
        bytes += size;
        sizes.push_back(size);
        entries.push_back(entry);
        while entries.len() > lines || bytes > MAX_PAGE {
            limited |= bytes > MAX_PAGE;
            bytes -= sizes.pop_front().unwrap();
            entries.pop_front();
        }
    }
    Ok(Page {
        entries,
        limited,
        running: false,
        problem: None,
    })
}

fn plain(text: &str) -> String {
    let mut result = String::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        let code = match c {
            '\x1b' => chars.next(),
            '\u{9b}' => Some('['),
            '\u{90}' | '\u{98}' | '\u{9d}'..='\u{9f}' => Some(']'),
            _ => {
                if !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}') {
                    result.push(c)
                } else if c == '\t' {
                    result.push(' ')
                }
                continue;
            }
        };
        match code {
            Some('[') => {
                chars.find(|c| ('@'..='~').contains(c));
            }
            Some(']' | 'P' | 'X' | '^' | '_') => {
                while let Some(next) = chars.next() {
                    if matches!(next, '\x07' | '\u{9c}')
                        || next == '\x1b' && chars.next() == Some('\\')
                    {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boundaries_are_exclusive_at_nanosecond_resolution() {
        assert_eq!(
            boundary("2026-01-01T00:00:00.999999999Z", 1).unwrap(),
            "1767225601.000000000"
        );
        assert_eq!(
            boundary("2026-01-01T01:00:00+01:00", -1).unwrap(),
            "1767225599.999999999"
        );
        assert!(boundary("2026-01-01T00:00:00Z&tail=all", 1).is_err());
    }

    #[test]
    fn separates_stderr_and_strips_terminal_instructions() {
        let mut wire = Vec::new();
        for (stream, message) in [
            (1, "\x1b[31m<test>\x1b[0m"),
            (2, "\x1b]52;c;secrets\x07error\u{202e}"),
        ] {
            let line = format!("2026-01-01T00:00:00.123456789Z {message}\n");
            wire.extend([stream, 0, 0, 0]);
            wire.extend((line.len() as u32).to_be_bytes());
            wire.extend(line.as_bytes());
        }
        let page = decode(&wire, false, 500).unwrap();
        assert!(!page.entries[0].stderr);
        assert_eq!(page.entries[0].text, "<test>");
        assert!(page.entries[1].stderr);
        assert_eq!(page.entries[1].text, "error");
        assert!(decode(&wire[..wire.len() - 1], false, 500).is_err());
    }

    #[test]
    fn keeps_unterminated_lines_when_the_stream_changes() {
        let mut wire = Vec::new();
        for (stream, text) in [(1, "unfinished"), (2, "error\n")] {
            let line = format!("2026-01-01T00:00:00.00000000{stream}Z {text}");
            wire.extend([stream, 0, 0, 0]);
            wire.extend((line.len() as u32).to_be_bytes());
            wire.extend(line.as_bytes());
        }
        let page = decode(&wire, false, 500).unwrap();
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[0].text, "unfinished");
        assert_eq!(page.entries[0].at, "2026-01-01T00:00:00.000000001Z");
        assert_eq!(page.entries[1].text, "error");
        assert!(page.entries[1].stderr);
    }

    #[test]
    fn caps_a_single_line_split_over_many_docker_frames() {
        let mut wire = Vec::new();
        for part in 0..65 {
            let data = if part == 64 {
                String::from("end\n")
            } else {
                "x".repeat(16384)
            };
            let line = format!("2026-01-01T00:00:00.{part:09}Z {data}");
            wire.extend([1, 0, 0, 0]);
            wire.extend((line.len() as u32).to_be_bytes());
            wire.extend(line.as_bytes());
        }
        let page = decode(&wire, false, 500).unwrap();
        assert_eq!(page.entries.len(), 1);
        assert_eq!(page.entries[0].text.len(), MAX_LINE);
        assert_eq!(page.entries[0].at, "2026-01-01T00:00:00.000000064Z");
        assert!(page.limited);
    }

    #[test]
    fn keeps_the_newest_tty_lines_within_the_encoded_size_limit() {
        let at = "2026-01-01T00:00:00.123456789Z";
        let wire = format!(
            "{}{at} {}\n{at} newest\n",
            format!("{at} {}\n", "\"".repeat(32768)).repeat(8),
            "🍓".repeat(250000)
        );
        let page = decode(wire.as_bytes(), true, 500).unwrap();
        assert!(page.limited);
        assert_eq!(page.entries.back().unwrap().text, "newest");
        assert_eq!(page.entries[page.entries.len() - 2].text.len(), MAX_LINE);
        assert!(serde_json::to_vec(&page).unwrap().len() <= MAX_PAGE);
    }
}
