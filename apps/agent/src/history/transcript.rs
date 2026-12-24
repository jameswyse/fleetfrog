use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::os::unix::fs::{FileExt, OpenOptionsExt};
use std::path::Path;

use aws_lc_rs::digest::{Context, SHA256};
use ruzstd::decoding::{FrameDecoder, StreamingDecoder};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::long_rows::LongRow;
use super::sources::SessionFile;
use super::{claude, codex, deepseek, grok};
use crate::protocol::{HistoryPosition, HistoryTool};
use crate::sha256_hex;

const LONG_LINE: u64 = 8 * 1024 * 1024;
const MAX_EVENT: usize = 64 * 1024 * 1024;
const PIECE_BYTES: usize = 4096;
const TAIL_BYTES: u64 = 64 * 1024;

struct Zstd(StreamingDecoder<BufReader<File>, FrameDecoder>);

impl Read for Zstd {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            let read = self.0.read(buf)?;
            if read > 0 || buf.is_empty() {
                return Ok(read);
            }
            if let Some(expected) = self.0.decoder.get_checksum_from_data()
                && self.0.decoder.get_calculated_checksum() != Some(expected)
            {
                return Err(io::ErrorKind::InvalidData.into());
            }
            if self.0.get_mut().fill_buf()?.is_empty() {
                return Ok(0);
            }
            let mut next = FrameDecoder::new();
            next.init(self.0.get_mut())
                .map_err(|_| io::ErrorKind::InvalidData)?;
            self.0.decoder = next;
        }
    }
}

fn open_file(path: &str) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;

    if file.metadata()?.is_file() {
        Ok(file)
    } else {
        Err(io::ErrorKind::InvalidData.into())
    }
}

pub(super) fn open(path: &str, offset: u64) -> io::Result<BufReader<Box<dyn Read>>> {
    let mut file = open_file(path)?;
    let mut input: Box<dyn Read> = match Path::new(path).extension().and_then(|s| s.to_str()) {
        Some("gz") => Box::new(flate2::read::MultiGzDecoder::new(file)),
        Some("zst" | "zstd") => Box::new(Zstd(
            StreamingDecoder::new(BufReader::new(file)).map_err(|_| io::ErrorKind::InvalidData)?,
        )),
        _ => {
            file.seek(SeekFrom::Start(offset))?;
            return Ok(BufReader::with_capacity(64 * 1024, Box::new(file)));
        }
    };

    io::copy(&mut input.by_ref().take(offset), &mut io::sink())?;

    Ok(BufReader::with_capacity(64 * 1024, input))
}

pub(super) struct Line {
    length: u64,
    pub row: Option<Value>,
}

pub(super) fn read_line(
    input: &mut impl BufRead,
    buffer: &mut Vec<u8>,
) -> io::Result<Option<Line>> {
    buffer.clear();

    let mut length = input.take(LONG_LINE).read_until(b'\n', buffer)? as u64;

    if buffer.last() == Some(&b'\n') {
        let row = serde_json::from_slice(buffer).ok();

        return Ok(Some(Line { length, row }));
    }
    if length < LONG_LINE {
        return Ok(None);
    }

    let mut long = LongRow::default();

    long.push(&std::mem::take(buffer));

    loop {
        let available = input.fill_buf()?;

        if available.is_empty() {
            return Ok(None);
        }

        let end = available.iter().position(|&byte| byte == b'\n');
        let used = end.map_or(available.len(), |end| end + 1);

        long.push(&available[..used]);
        input.consume(used);
        length += used as u64;

        if end.is_some() {
            let row = long
                .finish()
                .and_then(|row| serde_json::from_slice(&row).ok());

            return Ok(Some(Line { length, row }));
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Transcript {
    Codex(codex::Transcript),
    ClaudeCode(claude::Transcript),
    Deepseek(deepseek::Transcript),
    GrokBuild(String),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checkpoint {
    pub offset: u64,
    pub events: u64,
    pub position: HistoryPosition,
    transcript: Transcript,
    tail: String,
}

impl Checkpoint {
    pub fn start(tool: HistoryTool) -> Self {
        Self {
            offset: 0,
            events: 0,
            position: HistoryPosition::default(),
            transcript: match tool {
                HistoryTool::GrokBuild => Transcript::GrokBuild(Default::default()),
                HistoryTool::Deepseek => Transcript::Deepseek(Default::default()),
                HistoryTool::Codex => Transcript::Codex(Default::default()),
                HistoryTool::ClaudeCode => Transcript::ClaudeCode(Default::default()),
            },
            tail: String::new(),
        }
    }

    pub fn matches_index(&self, file: &SessionFile) -> bool {
        match &self.transcript {
            Transcript::GrokBuild(digest) => file
                .grok
                .as_ref()
                .is_some_and(|session| session.fingerprint() == *digest),
            _ => file.grok.is_none(),
        }
    }

    pub fn precedes(&self, file: &SessionFile) -> bool {
        file.grok.is_none()
            && !file.is_compressed()
            && file.size >= self.offset
            && read_tail(&file.path, self.offset).is_ok_and(|tail| tail == self.tail)
    }
}

fn read_tail(path: &str, offset: u64) -> io::Result<String> {
    let length = offset.min(TAIL_BYTES);
    let mut bytes = vec![0; length as usize];

    open_file(path)?.read_exact_at(&mut bytes, offset - length)?;
    Ok(sha256_hex(&bytes))
}

impl HistoryPosition {
    fn advance(&mut self, piece: &str) {
        const DIGITS: &[u8; 16] = b"0123456789abcdef";
        let mut hash = Context::new(&SHA256);

        hash.update(self.chain.as_bytes());
        hash.update(piece.as_bytes());
        self.chain.clear();

        for byte in hash.finish().as_ref() {
            self.chain.push(DIGITS[usize::from(byte >> 4)].into());
            self.chain.push(DIGITS[usize::from(byte & 15)].into());
        }

        self.pieces += 1;
    }
}

fn encode(event: &Value) -> String {
    let mut text = event.to_string();

    if text.len() >= MAX_EVENT {
        text = json!({"kind":"gap","at":event["at"],"model":event["model"],"turn":event["turn"]})
            .to_string();
    }

    text.push('\n');
    text
}

pub struct Piece<'a> {
    pub text: &'a str,
    pub before: &'a HistoryPosition,
    pub after: &'a HistoryPosition,
}

pub enum Reading<'a> {
    Piece(Piece<'a>),
    RowEnd(&'a Checkpoint),
}

fn emit(
    event: &Value,
    events: &mut u64,
    position: &mut HistoryPosition,
    visit: &mut impl FnMut(Reading<'_>) -> io::Result<()>,
) -> io::Result<()> {
    let text = encode(event);
    let mut remaining = text.as_str();

    *events += 1;

    while !remaining.is_empty() {
        let (piece, rest) =
            remaining.split_at(remaining.floor_char_boundary(PIECE_BYTES.min(remaining.len())));
        let before = position.clone();

        position.advance(piece);
        visit(Reading::Piece(Piece {
            text: piece,
            before: &before,
            after: position,
        }))?;
        remaining = rest;
    }

    Ok(())
}

pub fn read(
    file: &SessionFile,
    from: &Checkpoint,
    until: Option<u64>,
    stopped: impl Fn() -> bool,
    mut visit: impl FnMut(Reading<'_>) -> io::Result<()>,
) -> io::Result<Checkpoint> {
    let mut input = open(&file.path, from.offset)?;
    let mut buffer = Vec::new();
    let mut end = from.clone();
    let main = file.key.recording.subagent.is_none();
    let mut grok = file.grok.as_deref().map(grok::Transcript::new);

    while until.is_none_or(|until| end.offset < until) {
        if stopped() {
            return Err(io::ErrorKind::Interrupted.into());
        }

        let Some(line) = read_line(&mut input, &mut buffer)? else {
            break;
        };

        end.offset += line.length;

        let (events, position) = (&mut end.events, &mut end.position);
        let mut emit = |event: Value| emit(&event, events, position, &mut visit);

        match &mut end.transcript {
            Transcript::GrokBuild(_) => {
                grok.as_mut().unwrap().visit(line.row, &mut emit)?;
                continue;
            }
            Transcript::Deepseek(transcript) => {
                transcript.visit(line.row, &file.key.recording.session, &file.path, &mut emit)?
            }
            Transcript::Codex(transcript) => transcript.visit(line.row, &mut emit)?,
            Transcript::ClaudeCode(transcript) => transcript.visit(line.row, main, &mut emit)?,
        }

        visit(Reading::RowEnd(&end))?;
    }

    if let Some(grok) = grok {
        let (events, position) = (&mut end.events, &mut end.position);
        let fingerprint = grok.finish(|event| emit(&event, events, position, &mut visit))?;

        end.transcript = Transcript::GrokBuild(fingerprint);
    } else if !file.is_compressed() {
        end.tail = read_tail(&file.path, end.offset)?;
    }

    Ok(end)
}
