use std::collections::HashSet;
use std::collections::btree_map::{BTreeMap, Entry};
use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{SHA256, digest};
use ruzstd::decoding::{FrameDecoder, StreamingDecoder};
use serde_json::Value;

use super::{claude, codex};
use crate::config::is_uuid;
use crate::paths;
use crate::protocol::{HistorySource, HistoryTool};

const MAX_LINE: u64 = 64 * 1024 * 1024;

pub struct Session {
    path: PathBuf,
    pub tool: HistoryTool,
    pub events: usize,
    pub archived: bool,
    pub bytes: u64,
    lines: Vec<[u8; 32]>,
}

#[derive(Default)]
pub struct Preview {
    pub sessions: BTreeMap<String, Session>,
    pub held: usize,
    pub duplicates: usize,
    pub incomplete: usize,
}

impl Preview {
    pub fn recheck(mut self, home: &Path, source: &HistorySource) -> Option<Self> {
        let mut current = preview(home, source);
        for (id, session) in &mut self.sessions {
            let eligible = current.sessions.remove(id)?;
            if !eligible.lines.starts_with(&session.lines) {
                return None;
            }
            session.path = eligible.path;
        }
        Some(self)
    }
}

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

fn open(path: &Path) -> io::Result<BufReader<Box<dyn Read>>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let input: Box<dyn Read> = match path.extension().and_then(|s| s.to_str()) {
        Some("gz") => Box::new(flate2::read::MultiGzDecoder::new(file)),
        Some("zst" | "zstd") => Box::new(Zstd(
            StreamingDecoder::new(BufReader::new(file)).map_err(|_| io::ErrorKind::InvalidData)?,
        )),
        _ => Box::new(file),
    };
    Ok(BufReader::new(input))
}

fn read_line(input: &mut impl BufRead, line: &mut Vec<u8>) -> io::Result<bool> {
    line.clear();
    let len = input.take(MAX_LINE + 1).read_until(b'\n', line)?;
    if len as u64 > MAX_LINE {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(line.last() == Some(&b'\n'))
}

fn fingerprint(line: &[u8]) -> [u8; 32] {
    digest(&SHA256, line).as_ref().try_into().unwrap()
}

impl Session {
    pub fn read(&self, mut visit: impl FnMut(Value) -> io::Result<()>) -> io::Result<()> {
        let mut codex = codex::Transcript::default();
        let mut claude = claude::Transcript::default();
        let mut input = open(&self.path)?;
        let mut line = Vec::new();
        for expected in &self.lines {
            if !read_line(&mut input, &mut line)? || fingerprint(&line) != *expected {
                return Err(io::ErrorKind::InvalidData.into());
            }
            let row = serde_json::from_slice(&line)?;
            match self.tool {
                HistoryTool::Codex => visit(codex.event(row))?,
                HistoryTool::ClaudeCode => claude.visit(&row, &mut visit)?,
            }
        }
        Ok(())
    }
}

fn folder_check(source: &HistorySource) -> io::Result<impl Fn(&str) -> io::Result<bool>> {
    let folder = paths::resolve_existing(&source.folder)?;
    let conflicts = source
        .conflicts
        .iter()
        .map(|p| paths::resolve_existing(p))
        .collect::<io::Result<Vec<_>>>()?;
    let allowed = |path: &str, root: &str, excluded: &[String]| {
        paths::is_within(path, root) && !excluded.iter().any(|other| paths::is_within(path, other))
    };
    Ok(move |path: &str| {
        Ok(allowed(
            &paths::resolve("/", path),
            &source.folder,
            &source.conflicts,
        ) && allowed(&paths::resolve_existing(path)?, &folder, &conflicts))
    })
}

enum Match {
    Outside,
    Held,
    Approved(Session),
}

fn inspect(
    path: PathBuf,
    archived: bool,
    source: &HistorySource,
) -> io::Result<(String, Match, bool)> {
    let mut input = open(&path)?;
    let mut line = Vec::new();
    let complete = read_line(&mut input, &mut line)?;
    let meta: Value = serde_json::from_slice(&line)?;
    let payload = &meta["payload"];
    let Some(id) = payload["id"].as_str().filter(|id| is_uuid(id)) else {
        return Err(io::ErrorKind::InvalidData.into());
    };
    let result = if complete {
        inspect_records(path, archived, source, input, &mut line, &meta).unwrap_or(Match::Held)
    } else {
        Match::Held
    };
    let incomplete = !line.is_empty() && !line.ends_with(b"\n");
    Ok((id.to_ascii_lowercase(), result, incomplete))
}

fn inspect_records(
    path: PathBuf,
    archived: bool,
    source: &HistorySource,
    mut input: impl BufRead,
    line: &mut Vec<u8>,
    meta: &Value,
) -> io::Result<Match> {
    let payload = &meta["payload"];
    let Some(cwd) = payload["cwd"].as_str().filter(|s| s.starts_with('/')) else {
        return Ok(Match::Held);
    };
    if meta["type"] != "session_meta" {
        return Ok(Match::Held);
    }
    if !paths::is_within(&paths::resolve("/", cwd), &source.folder) {
        return Ok(Match::Outside);
    }
    let permitted = folder_check(source)?;
    let mut current = PathBuf::from(cwd);
    if !permitted(cwd)? || !payload["forked_from_id"].is_null() || !payload["forked_from"].is_null()
    {
        return Ok(Match::Held);
    }
    let mut session = Session {
        path,
        tool: HistoryTool::Codex,
        events: 1,
        archived,
        bytes: line.len() as u64,
        lines: vec![fingerprint(line)],
    };
    loop {
        let complete = read_line(&mut input, line)?;
        if line.is_empty() {
            break;
        }
        let row: Value = match serde_json::from_slice(line) {
            Err(_) if !complete => break,
            result => result?,
        };
        let payload = &row["payload"];
        match row["type"].as_str() {
            Some("session_meta") => return Ok(Match::Held),
            Some("turn_context") => {
                let Some(cwd) = payload["cwd"].as_str().filter(|s| s.starts_with('/')) else {
                    return Ok(Match::Held);
                };
                current = PathBuf::from(cwd);
                if !permitted(cwd)? {
                    return Ok(Match::Held);
                }
            }
            Some("response_item")
                if payload["type"] == "function_call"
                    && matches!(
                        payload["name"].as_str(),
                        Some("exec_command" | "shell_command" | "shell")
                    ) =>
            {
                if let Some(arguments) = payload["arguments"].as_str()
                    && let Ok(args) = serde_json::from_str::<Value>(arguments)
                    && let Some(dir) = args["workdir"].as_str()
                    && !permitted(&current.join(dir).to_string_lossy())?
                {
                    return Ok(Match::Held);
                }
            }
            _ => (),
        }
        if !complete {
            break;
        }
        session.events += 1;
        session.bytes += line.len() as u64;
        session.lines.push(fingerprint(line));
    }
    Ok(Match::Approved(session))
}

fn inspect_claude(
    path: PathBuf,
    id: &str,
    source: &HistorySource,
    line: &mut Vec<u8>,
) -> io::Result<Match> {
    let mut input = open(&path)?;
    let permitted = folder_check(source)?;
    let mut transcript = claude::Transcript::default();
    let mut in_folder = None;
    let mut session = Session {
        path,
        tool: HistoryTool::ClaudeCode,
        events: 0,
        archived: false,
        bytes: 0,
        lines: Vec::new(),
    };
    loop {
        let complete = read_line(&mut input, line)?;
        if line.is_empty() {
            break;
        }
        let row: Value = match serde_json::from_slice(line) {
            Err(_) if !complete => break,
            result => result?,
        };
        for directory in claude::working_directories(&row) {
            let Some(cwd) = directory.as_str().filter(|s| s.starts_with('/')) else {
                return Ok(Match::Held);
            };
            let inside = paths::is_within(&paths::resolve("/", cwd), &source.folder);
            if (inside && !permitted(cwd)?)
                || in_folder
                    .replace(inside)
                    .is_some_and(|previous| previous != inside)
            {
                return Ok(Match::Held);
            }
        }
        if in_folder == Some(false) {
            if !complete {
                break;
            }
            continue;
        }
        if !claude::allowed(&row, id, &permitted)? {
            return Ok(Match::Held);
        }
        if !complete {
            break;
        }
        transcript.visit(&row, |_| {
            session.events += 1;
            Ok(())
        })?;
        session.lines.push(fingerprint(line));
        session.bytes += line.len() as u64;
    }
    Ok(match in_folder {
        Some(false) => Match::Outside,
        Some(true) if session.events > 0 => Match::Approved(session),
        _ => Match::Held,
    })
}

pub fn preview(home: &Path, source: &HistorySource) -> Preview {
    let mut report = Preview::default();
    let mut selected = BTreeMap::<String, Match>::new();
    let mut with_subagents = HashSet::new();
    let roots: &[(&str, bool)] = match source.tool {
        HistoryTool::Codex => &[("sessions", false), ("archived_sessions", true)],
        HistoryTool::ClaudeCode => &[("projects", false)],
    };
    for &(dir, archived) in roots {
        let root = home.join(dir);
        if matches!(root.symlink_metadata(),Err(e) if e.kind()==io::ErrorKind::NotFound) {
            continue;
        }
        let mut folders = vec![root.clone()];
        while let Some(folder) = folders.pop() {
            if !folder.symlink_metadata().is_ok_and(|m| m.is_dir()) {
                report.held += 1;
                continue;
            }
            let Ok(entries) = folder.read_dir() else {
                report.held += 1;
                continue;
            };
            for entry in entries {
                let Ok(entry) = entry else {
                    report.held += 1;
                    continue;
                };
                let path = entry.path();
                let name = entry.file_name();
                let name = name.to_string_lossy();
                let directory = entry.file_type().is_ok_and(|kind| kind.is_dir());
                if source.tool == HistoryTool::ClaudeCode && folder != root && is_uuid(&name) {
                    if !directory
                        || !path
                            .join("subagents")
                            .symlink_metadata()
                            .is_err_and(|e| e.kind() == io::ErrorKind::NotFound)
                    {
                        with_subagents.insert(name.to_ascii_lowercase());
                    }
                    continue;
                }
                if directory {
                    if source.tool == HistoryTool::Codex || folder == root {
                        folders.push(path);
                    }
                    continue;
                }
                let candidate = match source.tool {
                    HistoryTool::Codex => {
                        if ![".jsonl", ".jsonl.gz", ".jsonl.zst", ".jsonl.zstd"]
                            .iter()
                            .any(|ext| name.ends_with(ext))
                        {
                            continue;
                        }
                        inspect(path, archived, source)
                    }
                    HistoryTool::ClaudeCode => {
                        let Some(id) = name.strip_suffix(".jsonl").filter(|s| is_uuid(s)) else {
                            continue;
                        };
                        if folder == root {
                            continue;
                        }
                        let mut line = Vec::new();
                        let result =
                            inspect_claude(path, id, source, &mut line).unwrap_or(Match::Held);
                        let unfinished = !line.is_empty() && !line.ends_with(b"\n");
                        Ok((id.to_ascii_lowercase(), result, unfinished))
                    }
                };
                let Ok((id, candidate, incomplete)) = candidate else {
                    report.held += 1;
                    continue;
                };
                report.incomplete += usize::from(incomplete);
                match selected.entry(id) {
                    Entry::Vacant(entry) => {
                        entry.insert(candidate);
                    }
                    Entry::Occupied(mut entry) => match (entry.get(), candidate) {
                        (Match::Outside, Match::Outside) => (),
                        (Match::Approved(previous), Match::Approved(session)) => {
                            if session.lines.starts_with(&previous.lines) {
                                if session.lines.len() > previous.lines.len() || previous.archived {
                                    entry.insert(Match::Approved(session));
                                }
                            } else if !previous.lines.starts_with(&session.lines) {
                                entry.insert(Match::Held);
                                continue;
                            }
                            report.duplicates += 1;
                        }
                        _ => {
                            entry.insert(Match::Held);
                        }
                    },
                }
            }
        }
    }
    for (id, candidate) in selected {
        match candidate {
            Match::Approved(session) if !with_subagents.contains(&id) => {
                report.sessions.insert(id, session);
            }
            Match::Held | Match::Approved(_) => report.held += 1,
            Match::Outside => (),
        }
    }
    report
}
