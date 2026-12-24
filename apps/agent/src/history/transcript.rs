use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::os::unix::fs::{FileExt, OpenOptionsExt};
use std::path::Path;

use aws_lc_rs::digest::{Context, SHA256};
use ruzstd::decoding::{FrameDecoder, StreamingDecoder};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::activity::{self, Emitted};
use super::sources::SessionFile;
use super::{claude, codex, deepseek, grok};
use crate::protocol::{ActivityPosition, HistoryPosition, HistoryTool};
use crate::sha256_hex;

const MAX_LINE: u64 = 64 * 1024 * 1024;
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

    file.seek(SeekFrom::Start(offset))?;

    let input: Box<dyn Read> = match Path::new(path).extension().and_then(|s| s.to_str()) {
        Some("gz") => Box::new(flate2::read::MultiGzDecoder::new(file)),
        Some("zst" | "zstd") => Box::new(Zstd(
            StreamingDecoder::new(BufReader::new(file)).map_err(|_| io::ErrorKind::InvalidData)?,
        )),
        _ => Box::new(file),
    };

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
    let mut length = 0;

    loop {
        buffer.clear();

        let read = input.take(MAX_LINE).read_until(b'\n', buffer)? as u64;

        length += read;

        if buffer.last() == Some(&b'\n') {
            let row = (length <= MAX_LINE)
                .then(|| serde_json::from_slice(buffer).ok())
                .flatten();

            return Ok(Some(Line { length, row }));
        }

        if read < MAX_LINE {
            return Ok(None);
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
    #[serde(default)]
    pub activity: Option<activity::Progress>,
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
            activity: Some(activity::Progress::start(tool)),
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

struct Events<'a, V> {
    count: &'a mut u64,
    position: &'a mut HistoryPosition,
    emitted: Emitted,
    visit: V,
}

impl<V: FnMut(Piece<'_>) -> io::Result<()>> Events<'_, V> {
    fn emit(&mut self, event: &Value) -> io::Result<()> {
        let text = encode(event);
        let mut remaining = text.as_str();

        self.emitted.record(*self.count, event);
        *self.count += 1;

        while !remaining.is_empty() {
            let (piece, rest) =
                remaining.split_at(remaining.floor_char_boundary(PIECE_BYTES.min(remaining.len())));
            let before = self.position.clone();

            self.position.advance(piece);
            (self.visit)(Piece {
                text: piece,
                before: &before,
                after: self.position,
            })?;
            remaining = rest;
        }

        Ok(())
    }
}

pub fn read(
    file: &SessionFile,
    from: &Checkpoint,
    until: Option<u64>,
    stopped: impl Fn() -> bool,
    visit: impl FnMut(Piece<'_>) -> io::Result<()>,
) -> io::Result<Checkpoint> {
    read_with_activity(file, from, until, stopped, visit, |_, _| Ok(()))
}

pub fn read_with_activity(
    file: &SessionFile,
    from: &Checkpoint,
    until: Option<u64>,
    stopped: impl Fn() -> bool,
    visit: impl FnMut(Piece<'_>) -> io::Result<()>,
    mut note: impl FnMut(Value, &ActivityPosition) -> io::Result<()>,
) -> io::Result<Checkpoint> {
    let mut input = open(&file.path, from.offset)?;
    let mut buffer = Vec::new();
    let mut end = from.clone();
    let main = file.key.recording.subagent.is_none();
    let mut activity = end.activity.take().filter(activity::Progress::is_current);
    let mut facts = Vec::new();
    let mut record =
        |facts: &mut Vec<Value>, emitted: &Emitted, activity: &mut activity::Progress| {
            facts
                .drain(..)
                .filter_map(|fact| activity::unless_implied(fact, emitted))
                .try_for_each(|fact| {
                    activity.advance(&fact);
                    note(fact, &activity.position)
                })
        };
    let mut events = Events {
        count: &mut end.events,
        position: &mut end.position,
        emitted: Emitted::default(),
        visit,
    };
    let mut grok = file.grok.as_deref().map(|session| {
        (
            grok::Transcript::new(session),
            activity::grok::Reader::new(session),
        )
    });

    while until.is_none_or(|until| end.offset < until) {
        if stopped() {
            return Err(io::ErrorKind::Interrupted.into());
        }

        let Some(line) = read_line(&mut input, &mut buffer)? else {
            break;
        };
        let row = line.row.as_ref();

        end.offset += line.length;
        events.emitted.begin(*events.count);

        let mut emit = |event: Value| events.emit(&event);

        match &mut end.transcript {
            Transcript::GrokBuild(_) => grok.as_mut().unwrap().0.visit(row, &mut emit)?,
            Transcript::Deepseek(transcript) => {
                transcript.visit(row, &file.key.recording.session, &file.path, &mut emit)?
            }
            Transcript::Codex(transcript) => transcript.visit(row, &mut emit)?,
            Transcript::ClaudeCode(transcript) => transcript.visit(row, main, &mut emit)?,
        }

        if let (Some(row), Some(activity)) = (row, &mut activity) {
            if let Some((_, reader)) = &mut grok {
                reader.visit(row, &events.emitted);
            }
            activity.visit(row, main, &events.emitted, &mut facts);
            record(&mut facts, &events.emitted, activity)?;
        }
    }

    if let Some((transcript, reader)) = grok {
        end.transcript = Transcript::GrokBuild(transcript.finish(|event| events.emit(&event))?);

        activity = activity.filter(|_| reader.finish(&mut facts).is_ok());
        if let Some(activity) = &mut activity {
            record(&mut facts, &events.emitted, activity)?;
        }
    } else if !file.is_compressed() {
        end.tail = read_tail(&file.path, end.offset)?;
    }

    if let Some(activity) = &mut activity {
        activity.position.events = end.events;
    }

    end.activity = activity;
    Ok(end)
}
