use std::io;

use ring::digest::{Context, SHA256};
use serde_json::json;
use tokio::sync::mpsc;

use super::{
    preview::{Preview, Session},
    request,
};
use crate::hub::rpc::HubClient;
use crate::protocol::{HistoryPosition, HistoryReply, HistoryTool};

const PIECE_BYTES: usize = 4096;
const BATCH_BYTES: usize = 12 * 1024;

impl HistoryPosition {
    fn advance(&mut self, piece: &str) {
        let mut hash = Context::new(&SHA256);
        hash.update(self.chain.as_bytes());
        hash.update(piece.as_bytes());
        self.chain = hash
            .finish()
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        self.pieces += 1;
    }
}

struct Batch {
    start: HistoryPosition,
    end: HistoryPosition,
    pieces: Vec<String>,
}

fn batches(
    session: Session,
    resume: HistoryPosition,
    sender: mpsc::Sender<Batch>,
) -> io::Result<()> {
    let mut cursor = HistoryPosition {
        pieces: 0,
        chain: String::new(),
    };
    let mut batch = Batch {
        start: resume.clone(),
        end: resume.clone(),
        pieces: Vec::new(),
    };
    let mut bytes = 0;
    let send = |batch| {
        sender
            .blocking_send(batch)
            .map_err(|_| io::ErrorKind::BrokenPipe)
    };
    session.read(|row| {
        let mut event = row.to_string();
        event.push('\n');
        let mut remaining = event.as_str();
        while !remaining.is_empty() {
            let (piece, rest) =
                remaining.split_at(remaining.floor_char_boundary(PIECE_BYTES.min(remaining.len())));
            remaining = rest;
            if cursor.pieces < resume.pieces {
                cursor.advance(piece);
                continue;
            }
            if cursor.pieces == resume.pieces && cursor != resume {
                return Err(io::ErrorKind::InvalidData.into());
            }
            let encoded = serde_json::to_string(piece)?.len() + 1;
            if bytes + encoded > BATCH_BYTES || batch.pieces.len() == 64 {
                let next = Batch {
                    start: cursor.clone(),
                    end: cursor.clone(),
                    pieces: Vec::new(),
                };
                send(std::mem::replace(&mut batch, next))?;
                bytes = 0;
            }
            cursor.advance(piece);
            batch.pieces.push(piece.to_owned());
            batch.end = cursor.clone();
            bytes += encoded;
        }
        Ok(())
    })?;
    if cursor.pieces <= resume.pieces && cursor != resume {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if !batch.pieces.is_empty() {
        send(batch)?
    }
    Ok(())
}

const STOPPED: &str =
    "History import paused. Check the source approval and connection, then run the import again.";

async fn position(
    client: &HubClient,
    tag: &str,
    payload: serde_json::Value,
) -> Result<Option<HistoryPosition>, &'static str> {
    let reply = request(client, tag, payload).await.ok_or(STOPPED)?;
    match serde_json::from_value(reply).map_err(|_| STOPPED)? {
        HistoryReply::Position { position } => Ok(Some(position)),
        HistoryReply::Held => Ok(None),
        HistoryReply::Denied | HistoryReply::Unavailable => Err(STOPPED),
    }
}

pub(super) async fn run(
    client: &HubClient,
    source: &str,
    preview: Preview,
) -> Result<(), &'static str> {
    let mut held = 0;
    for (session, file) in preview.sessions {
        let key = match file.tool {
            HistoryTool::Codex => json!({"version":2,"source":source,"session":session}),
            HistoryTool::ClaudeCode => {
                json!({"version":3,"tool":file.tool,"source":source,"session":session})
            }
        };
        let Some(resume) = position(client, "HistoryPosition", key.clone()).await? else {
            held += 1;
            continue;
        };
        let target = file.events;
        let (sender, mut receiver) = mpsc::channel(1);
        let read = tokio::task::spawn_blocking(move || batches(file, resume, sender));
        let mut rejected = false;
        while let Some(batch) = receiver.recv().await {
            let mut payload = key.clone();
            payload["target"] = json!(target);
            payload["position"] = json!(batch.start);
            payload["pieces"] = json!(batch.pieces);
            match position(client, "HistoryBatch", payload).await? {
                Some(end) if end == batch.end => (),
                Some(_) => return Err(STOPPED),
                None => {
                    rejected = true;
                    receiver.close();
                    break;
                }
            }
        }
        if read.await.map_err(|_| STOPPED)?.is_err() || rejected {
            held += 1
        }
    }
    if held == 0 {
        println!("History import finished.");
    } else {
        eprintln!(
            "History import finished. Sessions held because they changed, were purged or could not be read: {held}."
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::preview::preview;
    use crate::protocol::HistorySource;
    use crate::test_support::Sandbox;
    use std::path::Path;

    #[test]
    fn a_checkpoint_inside_a_large_result_requires_the_same_prefix() {
        let dir = Sandbox::new();
        std::fs::create_dir(dir.path("sessions")).unwrap();
        let path = dir.path("sessions/one.jsonl");
        let source = HistorySource {
            tool: crate::protocol::HistoryTool::Codex,
            owner: "owner".into(),
            account: "owner@example.test".into(),
            project: "project".into(),
            folder: "/orchard".into(),
            conflicts: vec![],
        };
        let result = "line 🎛".repeat(20000) + " Result_50%";
        let file =
            include_str!("../../tests/fixtures/codex.jsonl").replace("failed Result_50%", &result);
        let read = |text: &str, resume: HistoryPosition| {
            std::fs::write(&path, text).unwrap();
            let session = preview(Path::new(&dir.path("")), &source)
                .sessions
                .into_values()
                .next()
                .unwrap();
            let (sender, mut receiver) = mpsc::channel(128);
            let status = batches(session, resume, sender);
            let mut batches = Vec::new();
            while let Ok(batch) = receiver.try_recv() {
                batches.push(batch)
            }
            (status, batches)
        };
        let (status, all) = read(
            &file,
            HistoryPosition {
                pieces: 0,
                chain: String::new(),
            },
        );
        status.unwrap();
        assert!(all.len() > 3);
        for batch in &all {
            assert!(serde_json::to_vec(&batch.pieces).unwrap().len() <= BATCH_BYTES + 1);
        }
        let body = |batches: &[Batch]| {
            batches
                .iter()
                .flat_map(|b| b.pieces.iter())
                .map(String::as_str)
                .collect::<String>()
        };
        assert!(body(&all).contains(&result));
        let resume = all[1].end.clone();
        let (status, rest) = read(&file, resume.clone());
        status.unwrap();
        assert_eq!(body(&rest), body(&all[2..]));
        let (status, rest) = read(
            &file.replace("failing revision", "changed revision"),
            resume,
        );
        assert!(status.is_err());
        assert!(rest.is_empty());
    }
}
