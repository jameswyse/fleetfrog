use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::os::unix::fs::{FileExt, OpenOptionsExt};
use std::path::Path;

use aws_lc_rs::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::activity::{self, Emitted};
use super::long_rows::LongRow;
use super::sources::SessionFile;
use super::titles::{SavedTitle, read_title};
use super::{
    antigravity, claude, codex, deepseek, grok, kimi, opencode, opencode_database, pi, zcode,
    zcode_database,
};
use crate::protocol::{ActivityPosition, HistoryPosition, HistoryTool};
use crate::sha256_hex;

const LONG_LINE: u64 = 8 * 1024 * 1024;
const MAX_EVENT: usize = 64 * 1024 * 1024;
const EXTENDED_EVENTS: u32 = 2;
const PIECE_BYTES: usize = 4096;
const TAIL_BYTES: u64 = 64 * 1024;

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
        Some("zst" | "zstd") => Box::new(zstd::Decoder::new(file)?),
        _ => {
            file.seek(SeekFrom::Start(offset))?;
            return Ok(BufReader::with_capacity(64 * 1024, Box::new(file)));
        }
    };

    io::copy(&mut input.by_ref().take(offset), &mut io::sink())?;

    Ok(BufReader::with_capacity(64 * 1024, input))
}

pub(super) struct Line {
    pub length: u64,
    pub row: Option<Value>,
}

pub(super) fn read_line(
    input: &mut impl BufRead,
    buffer: &mut Vec<u8>,
) -> io::Result<Option<Line>> {
    read_hashed_line(input, buffer, None)
}

pub(super) fn read_hashed_line(
    input: &mut impl BufRead,
    buffer: &mut Vec<u8>,
    mut prefix: Option<&mut Context>,
) -> io::Result<Option<Line>> {
    buffer.clear();

    let mut length = input.take(LONG_LINE).read_until(b'\n', buffer)? as u64;

    if buffer.last() == Some(&b'\n') {
        if let Some(hash) = prefix {
            hash.update(buffer);
        }
        let row = serde_json::from_slice(buffer).ok();

        return Ok(Some(Line { length, row }));
    }
    if length < LONG_LINE {
        return Ok(None);
    }

    let mut long = LongRow::default();
    let mut pending = prefix.as_deref().cloned();
    if let Some(hash) = &mut pending {
        hash.update(buffer);
    }

    long.push(&std::mem::take(buffer));

    loop {
        let available = input.fill_buf()?;

        if available.is_empty() {
            return Ok(None);
        }

        let end = available.iter().position(|&byte| byte == b'\n');
        let used = end.map_or(available.len(), |end| end + 1);

        if let Some(hash) = &mut pending {
            hash.update(&available[..used]);
        }
        long.push(&available[..used]);
        input.consume(used);
        length += used as u64;

        if end.is_some() {
            if let (Some(hash), Some(done)) = (prefix.take(), pending.take()) {
                *hash = done;
            }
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
    Pi(pi::Transcript),
    Opencode(opencode::Transcript),
    Zcode(zcode::Transcript),
    KimiCode(kimi::Transcript),
    Antigravity(antigravity::Transcript),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum EventForm {
    #[default]
    Original,
    Extended,
}

impl EventForm {
    pub fn read_by(hub: Option<u32>) -> Self {
        if hub >= Some(EXTENDED_EVENTS) {
            Self::Extended
        } else {
            Self::Original
        }
    }

    fn express(self, mut event: Value) -> Value {
        if self == Self::Original
            && let Some(fields) = event.as_object_mut()
        {
            if fields["kind"] == "compaction" {
                fields["kind"] = json!("user");
            }
            fields.remove("responseId");
        }
        event
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checkpoint {
    #[serde(default)]
    form: EventForm,
    pub offset: u64,
    pub events: u64,
    pub position: HistoryPosition,
    transcript: Transcript,
    tail: String,
    #[serde(default)]
    pub activity: Option<activity::Progress>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<SavedTitle>,
}

impl Checkpoint {
    pub fn start(tool: HistoryTool, events: Option<u32>) -> Self {
        Self {
            form: EventForm::read_by(events),
            offset: 0,
            events: 0,
            position: HistoryPosition::default(),
            transcript: match tool {
                HistoryTool::GrokBuild => Transcript::GrokBuild(Default::default()),
                HistoryTool::Deepseek => Transcript::Deepseek(Default::default()),
                HistoryTool::Pi => Transcript::Pi(Default::default()),
                HistoryTool::Zcode => Transcript::Zcode(Default::default()),
                HistoryTool::Opencode => Transcript::Opencode(Default::default()),
                HistoryTool::KimiCode => Transcript::KimiCode(Default::default()),
                HistoryTool::Antigravity => Transcript::Antigravity(Default::default()),
                HistoryTool::Codex => Transcript::Codex(Default::default()),
                HistoryTool::ClaudeCode => Transcript::ClaudeCode(Default::default()),
            },
            tail: String::new(),
            activity: Some(activity::Progress::start(tool, events)),
            title: None,
        }
    }

    pub fn parser_version(&self) -> u32 {
        match self.transcript {
            Transcript::Zcode(_) | Transcript::Antigravity(_) => 4,
            Transcript::ClaudeCode(_) => 5,
            _ => 3,
        }
    }

    pub fn is_in(&self, form: EventForm) -> bool {
        self.form == form
    }

    pub fn without_activity(self) -> Self {
        Self {
            activity: None,
            ..self
        }
    }

    fn cover_events(&mut self) {
        if let Some(activity) = &mut self.activity {
            activity.position.events = self.events;
        }
    }

    pub fn matches_index(&self, file: &SessionFile) -> bool {
        match &self.transcript {
            Transcript::Antigravity(transcript) => transcript.matches_tasks(file),
            Transcript::GrokBuild(digest) => file
                .grok()
                .is_some_and(|session| session.fingerprint() == *digest),
            _ => file.grok().is_none(),
        }
    }

    pub fn precedes(&self, file: &SessionFile) -> io::Result<bool> {
        if let Some(session) = file.opencode() {
            return Ok(self.holds_undone_messages(file)?
                || file.active && session.last_message(self.offset)? == self.tail);
        }

        Ok(file.active
            && !matches!(&self.transcript, Transcript::ClaudeCode(t) if t.ends_with_command)
            && file.grok().is_none()
            && self.matches_index(file)
            && !file.is_compressed()
            && file.size >= self.offset
            && read_tail(&file.path, self.offset).is_ok_and(|tail| tail == self.tail))
    }

    fn holds_undone_messages(&self, file: &SessionFile) -> io::Result<bool> {
        match (&self.transcript, file.opencode()) {
            (Transcript::Opencode(transcript), Some(session)) => {
                Ok(session.messages_before(self.offset)? < transcript.rows)
            }
            _ => Ok(false),
        }
    }
}

pub(super) fn prefix_hash(path: &str, mut length: u64) -> io::Result<Context> {
    let mut input = open_file(path)?;
    let mut hash = Context::new(&SHA256);
    let mut buffer = [0; 64 * 1024];
    while length > 0 {
        let take = length.min(buffer.len() as u64) as usize;
        input.read_exact(&mut buffer[..take])?;
        hash.update(&buffer[..take]);
        length -= take as u64;
    }
    Ok(hash)
}

pub(super) fn digest(hash: Context) -> String {
    crate::hex(hash.finish().as_ref()).collect()
}

pub(super) fn checked_prefix(path: &str, length: u64, expected: Option<&str>) -> Option<Context> {
    let expected = expected?;
    let hash = prefix_hash(path, length).ok()?;
    (digest(hash.clone()) == expected).then_some(hash)
}

fn read_tail(path: &str, offset: u64) -> io::Result<String> {
    let length = offset.min(TAIL_BYTES);
    let mut bytes = vec![0; length as usize];

    open_file(path)?.read_exact_at(&mut bytes, offset - length)?;
    Ok(sha256_hex(&bytes))
}

impl HistoryPosition {
    fn advance(&mut self, piece: &str) {
        let mut hash = Context::new(&SHA256);

        hash.update(self.chain.as_bytes());
        hash.update(piece.as_bytes());
        self.chain.clear();
        self.chain.extend(crate::hex(hash.finish().as_ref()));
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
    Activity {
        row: Value,
        after: &'a ActivityPosition,
    },
    RowEnd(&'a Checkpoint),
}

struct Events<'a, V> {
    form: EventForm,
    count: &'a mut u64,
    position: &'a mut HistoryPosition,
    emitted: &'a mut Emitted,
    visit: &'a mut V,
}

impl<V: FnMut(Reading<'_>) -> io::Result<()>> Events<'_, V> {
    fn emit(&mut self, event: Value) -> io::Result<()> {
        let event = &self.form.express(event);
        let text = encode(event);
        let mut remaining = text.as_str();

        self.emitted.record(*self.count, event);
        *self.count += 1;

        while !remaining.is_empty() {
            let (piece, rest) =
                remaining.split_at(remaining.floor_char_boundary(PIECE_BYTES.min(remaining.len())));
            let before = self.position.clone();

            self.position.advance(piece);
            (self.visit)(Reading::Piece(Piece {
                text: piece,
                before: &before,
                after: self.position,
            }))?;
            remaining = rest;
        }

        Ok(())
    }
}

fn record_activity(
    facts: &mut Vec<Value>,
    emitted: &Emitted,
    activity: &mut activity::Progress,
    visit: &mut impl FnMut(Reading<'_>) -> io::Result<()>,
) -> io::Result<()> {
    for row in facts
        .drain(..)
        .filter_map(|fact| activity::unless_implied(fact, emitted))
    {
        activity.advance(&row);
        visit(Reading::Activity {
            row,
            after: &activity.position,
        })?;
    }

    Ok(())
}

enum Rows<'a> {
    Log {
        input: BufReader<Box<dyn Read>>,
        buffer: Vec<u8>,
        offset: u64,
    },
    Opencode(opencode_database::Messages<'a>),
    Zcode(zcode_database::Messages<'a>, u64),
}

struct Row {
    value: Option<Value>,
    end: u64,
}

impl<'a> Rows<'a> {
    fn open(file: &'a SessionFile, from: &Checkpoint, until: Option<u64>) -> io::Result<Self> {
        let offset = from.offset;

        if let Some(session) = file.zcode() {
            return Ok(Self::Zcode(
                zcode_database::Messages::open(session, offset, until.is_none() && file.active)?,
                offset,
            ));
        }

        Ok(match file.opencode() {
            Some(session) => {
                let waits_for_last_step =
                    until.is_none() && (file.active || from.holds_undone_messages(file)?);

                Self::Opencode(opencode_database::Messages::open(
                    session,
                    offset,
                    until,
                    waits_for_last_step,
                )?)
            }
            None => Self::Log {
                input: open(&file.path, offset)?,
                buffer: Vec::new(),
                offset,
            },
        })
    }

    fn next(&mut self) -> io::Result<Option<Row>> {
        match self {
            Self::Log {
                input,
                buffer,
                offset,
            } => Ok(read_line(input, buffer)?.map(|line| {
                *offset += line.length;
                Row {
                    value: line.row,
                    end: *offset,
                }
            })),
            Self::Zcode(messages, offset) => Ok(messages.next()?.map(|message| {
                *offset += 1;
                Row {
                    value: Some(message),
                    end: *offset,
                }
            })),
            Self::Opencode(messages) => Ok(messages.next()?.map(|message| Row {
                value: Some(message.row),
                end: message.seq + 1,
            })),
        }
    }
}

pub fn read(
    file: &SessionFile,
    from: &Checkpoint,
    until: Option<u64>,
    stopped: impl Fn() -> bool,
    mut visit: impl FnMut(Reading<'_>) -> io::Result<()>,
) -> io::Result<Checkpoint> {
    let mut rows = Rows::open(file, from, until)?;
    let mut last = None;
    let mut following = None;
    let mut end = from.clone();
    let main = file.key.recording.subagent.is_none();
    let mut facts = Vec::new();
    let mut emitted = Emitted::default();
    let mut grok = match file.grok() {
        Some(session) => Some((
            session,
            grok::Transcript::new(session).map_err(|_| io::ErrorKind::ResourceBusy)?,
            activity::grok::Reader::default(),
        )),
        None => None,
    };

    let mut conversation = match &from.transcript {
        Transcript::Antigravity(transcript) => antigravity::Conversation::read(file, transcript)?,
        _ => Default::default(),
    };

    while until.is_none_or(|until| end.offset < until) {
        if stopped() {
            return Err(io::ErrorKind::Interrupted.into());
        }

        let next = match following.take() {
            Some(row) => row,
            None => rows.next()?,
        };
        let Some(Row { value, end: offset }) = next else {
            break;
        };
        let row = value.as_ref();
        if let (Some(screened), Some(row)) = (&file.screened, row)
            && !screened.includes_row(row)
        {
            return Err(io::ErrorKind::ResourceBusy.into());
        }

        end.offset = offset;
        emitted.begin(end.events);

        let mut events = Events {
            form: end.form,
            count: &mut end.events,
            position: &mut end.position,
            emitted: &mut emitted,
            visit: &mut visit,
        };
        let mut emit = |event: Value| events.emit(event);

        match &mut end.transcript {
            Transcript::GrokBuild(_) => grok.as_mut().unwrap().1.visit(row, &mut emit)?,
            Transcript::Deepseek(transcript) => {
                transcript.visit(row, &file.key.recording.session, &file.path, &mut emit)?
            }
            Transcript::Pi(transcript) => transcript.visit(row, &file.path, &mut emit)?,
            Transcript::Zcode(transcript) => {
                if let (Some(row), Some(session)) = (row, file.zcode()) {
                    transcript.visit(row, session, &mut emit)?;
                }
            }
            Transcript::Opencode(transcript) => {
                if let (Some(row), Some(session)) = (row, file.opencode()) {
                    transcript.visit(offset, row, session, &mut emit)?;
                }
            }
            Transcript::KimiCode(transcript) => transcript.visit(row, &mut emit)?,
            Transcript::Antigravity(transcript) => {
                transcript.visit(row, &mut conversation, file, &mut emit)?
            }
            Transcript::Codex(transcript) => transcript.visit(row, &mut emit)?,
            Transcript::ClaudeCode(transcript) => {
                transcript.ends_with_command = false;
                let request = if let Some(command) = row
                    && let Some(name) = claude::command(command)
                {
                    let next = if until.is_none_or(|until| offset < until) {
                        rows.next()?
                    } else {
                        None
                    };
                    transcript.ends_with_command = next.is_none();
                    following
                        .insert(next)
                        .as_ref()
                        .and_then(|next| next.value.as_ref())
                        .and_then(|meta| claude::inline_request(command, name, meta))
                } else {
                    None
                };
                transcript.visit(row, main, request, &mut emit)?;
            }
        }

        if let Some(row) = row
            && main
        {
            read_title(file.key.tool, row, &mut end.title);
        }

        if let (Some(row), Some(activity)) = (row, &mut end.activity) {
            if let Some((_, _, reader)) = &mut grok {
                reader.visit(&emitted);
            }
            activity.visit(row, main, &emitted, &mut facts);
            record_activity(&mut facts, &emitted, activity, &mut visit)?;
        }

        if grok.is_none() {
            end.cover_events();
            visit(Reading::RowEnd(&end))?;
        }
        last = value;
    }

    if let Some((session, transcript, reader)) = grok {
        emitted.begin(end.events);

        let mut events = Events {
            form: end.form,
            count: &mut end.events,
            position: &mut end.position,
            emitted: &mut emitted,
            visit: &mut visit,
        };
        let recorded = transcript.finish(|event| events.emit(event))?;

        end.transcript = Transcript::GrokBuild(session.fingerprint().to_owned());

        if let Some(activity) = &mut end.activity {
            reader.finish(session, &recorded, &mut facts);
            record_activity(&mut facts, &emitted, activity, &mut visit)?;
        }
    } else if file.opencode().is_some() {
        if let Some(message) = last {
            end.tail = opencode_database::digest(&message);
        }
    } else if !file.is_compressed() && (end.offset != from.offset || from.tail.is_empty()) {
        end.tail = read_tail(&file.path, end.offset)?;
    }

    end.cover_events();
    Ok(end)
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use super::open;
    use crate::test_support::Sandbox;

    #[test]
    fn a_damaged_zstd_file_never_reads_as_a_shorter_session() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl.zst");
        let text = |fruit: &str| -> String {
            (0..20_000)
                .map(|number| format!("{{\"row\":{number},\"fruit\":\"{fruit}\"}}\n"))
                .collect()
        };
        let frame = |text: &str| {
            let mut encoder = zstd::Encoder::new(Vec::new(), 3).unwrap();
            encoder.include_checksum(true).unwrap();
            std::io::copy(&mut text.as_bytes(), &mut encoder).unwrap();
            encoder.finish().unwrap()
        };
        let read = |contents: &[u8]| {
            std::fs::write(&path, contents).unwrap();
            let mut text = String::new();
            open(&path, 0)?.read_to_string(&mut text).map(|_| text)
        };
        let (mango, kiwi) = (text("mango"), text("kiwi"));
        let whole = [frame(&mango), frame(&kiwi)].concat();
        let end = whole.len();
        let mut wrong_checksum = whole.clone();
        wrong_checksum[end - 1] ^= 1;

        assert_eq!(read(&whole).unwrap(), mango + &kiwi);
        assert!(read(&wrong_checksum).is_err());
        assert!(read(&[&whole[..], b"not a frame"].concat()).is_err());
        assert!(read(&[]).is_err());

        for length in [2, 100, end / 2 + 100, end - 2] {
            assert!(read(&whole[..length]).is_err(), "{length} of {end}");
        }
    }
}

#[cfg(test)]
mod resuming_tests {
    use super::*;
    use crate::history::sources::{Source, session_file};
    use crate::protocol::Recording;
    use crate::test_support::Sandbox;

    const FIXTURES: [(HistoryTool, &[u8]); 4] = [
        (
            HistoryTool::Codex,
            include_bytes!("../../tests/fixtures/codex.jsonl"),
        ),
        (
            HistoryTool::ClaudeCode,
            include_bytes!("../../tests/fixtures/claude-code.jsonl"),
        ),
        (
            HistoryTool::Deepseek,
            include_bytes!("../../tests/fixtures/deepseek.jsonl"),
        ),
        (
            HistoryTool::Pi,
            include_bytes!("../../tests/fixtures/activity/pi.jsonl"),
        ),
    ];

    fn damaged(contents: &[u8]) -> Vec<u8> {
        contents
            .iter()
            .enumerate()
            .map(|(index, byte)| if index % 211 == 210 { 0xff } else { *byte })
            .collect()
    }

    #[test]
    fn a_session_read_while_it_is_written_ends_as_one_read_whole() {
        let home = Sandbox::new();

        for (tool, contents) in FIXTURES {
            for (kind, contents) in [("whole", contents.to_vec()), ("damaged", damaged(contents))] {
                let path = std::path::PathBuf::from(home.path("session.jsonl"));
                let recording = Recording {
                    session: "0f8fad5b-d9cb-469f-a165-70867728950e".into(),
                    subagent: None,
                };
                let read_from = |from: &Checkpoint, contents: &[u8]| {
                    std::fs::write(&path, contents).unwrap();

                    let file = session_file(path.clone(), tool, recording.clone(), Source::Log);

                    read(&file.unwrap(), from, None, || false, |_| Ok(())).ok()
                };
                let start = Checkpoint::start(tool, Some(2));
                let whole = read_from(&start, &contents);

                assert!(
                    whole.is_some() || kind == "damaged",
                    "a whole {tool:?} session"
                );

                for written in (0..contents.len()).step_by(contents.len().div_ceil(60)) {
                    let resumed = read_from(&start, &contents[..written])
                        .and_then(|partly| read_from(&partly, &contents));

                    assert!(
                        resumed == whole,
                        "a {kind} {tool:?} session cut at byte {written}"
                    );
                }
            }
        }
    }
}
