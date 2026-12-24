use std::io;

use tokio::sync::mpsc;

use super::sources::SessionFile;
use super::transcript::{Checkpoint, Reading, read};
use crate::protocol::HistoryPosition;

pub const LARGEST_PLAIN_BATCH: BatchLimit = BatchLimit {
    bytes: 224 * 1024,
    pieces: 64,
};
pub const LARGEST_BATCH: BatchLimit = BatchLimit {
    bytes: 960 * 1024,
    pieces: 2048,
};

#[derive(Clone, Copy)]
pub struct BatchLimit {
    pub bytes: usize,
    pub pieces: usize,
}

pub struct Batch {
    pub start: HistoryPosition,
    pub end: HistoryPosition,
    pub pieces: Vec<String>,
    pub checkpoint: Option<Checkpoint>,
}

pub struct Upload {
    pub file: SessionFile,
    pub from: Checkpoint,
    pub resume: HistoryPosition,
    pub end: Checkpoint,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Ended {
    Complete,
    Diverged,
    Changed,
}

impl Upload {
    pub fn read_batches(
        self,
        stopped: impl Fn() -> bool,
        mut limits: mpsc::Receiver<BatchLimit>,
        batches: mpsc::Sender<Batch>,
    ) -> io::Result<Ended> {
        let mut batch: Option<Batch> = None;
        let mut limit = LARGEST_PLAIN_BATCH;
        let mut bytes = 0;
        let mut diverged = false;
        let send = |batch| {
            batches
                .blocking_send(batch)
                .map_err(|_| io::ErrorKind::BrokenPipe)
        };
        let visit = |reading: Reading<'_>| {
            let piece = match reading {
                Reading::Piece(piece) => piece,
                Reading::RowEnd(checkpoint) => {
                    if let Some(batch) = &mut batch {
                        batch.checkpoint.get_or_insert_with(|| checkpoint.clone());
                    }
                    return Ok(());
                }
                Reading::Activity { .. } => return Ok(()),
            };

            if piece.before.pieces < self.resume.pieces {
                return Ok(());
            }
            if piece.before.pieces == self.resume.pieces && *piece.before != self.resume {
                diverged = true;
                return Err(io::ErrorKind::InvalidData.into());
            }

            let encoded = serde_json::to_string(piece.text)?.len() + 1;

            if let Some(full) = batch.take_if(|batch| {
                bytes + encoded > limit.bytes || batch.pieces.len() == limit.pieces
            }) {
                send(full)?;
            }

            let batch = match &mut batch {
                Some(batch) => batch,
                None => {
                    limit = limits.blocking_recv().ok_or(io::ErrorKind::BrokenPipe)?;
                    bytes = 0;
                    batch.insert(Batch {
                        start: piece.before.clone(),
                        end: piece.before.clone(),
                        pieces: Vec::new(),
                        checkpoint: None,
                    })
                }
            };

            batch.pieces.push(piece.text.to_owned());
            batch.end.clone_from(piece.after);
            bytes += encoded;
            Ok(())
        };
        let read = read(
            &self.file,
            &self.from,
            Some(self.end.offset),
            stopped,
            visit,
        );

        if diverged {
            return Ok(Ended::Diverged);
        }
        if read? != self.end {
            return Ok(Ended::Changed);
        }
        if let Some(last) = batch {
            send(last)?;
        }
        Ok(Ended::Complete)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::history::sources::{Source, session_file};
    use crate::history::transcript::EventForm;
    use crate::protocol::{HistoryTool, Recording};
    use crate::test_support::Sandbox;

    const ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const CODEX: &str = include_str!("../../tests/fixtures/codex.jsonl");
    const CLAUDE: &str = include_str!("../../tests/fixtures/claude-code.jsonl");

    fn uploaded(upload: Upload) -> (Vec<Batch>, Ended) {
        let (sizes, requested) = mpsc::channel(1);
        let (sender, mut received) = mpsc::channel(1);
        let reading =
            std::thread::spawn(move || upload.read_batches(|| false, requested, sender).unwrap());
        let mut batches = Vec::new();

        loop {
            let _ = sizes.blocking_send(BatchLimit {
                bytes: 600,
                pieces: 64,
            });
            let Some(batch) = received.blocking_recv() else {
                return (batches, reading.join().unwrap());
            };
            batches.push(batch);
        }
    }

    #[test]
    fn an_upload_resumed_after_any_batch_sends_exactly_the_rest() {
        let home = Sandbox::new();
        let gzip = |text: &str| {
            let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
            gzip.write_all(text.as_bytes()).unwrap();
            gzip.finish().unwrap()
        };
        let zstd = |text: &str| zstd::encode_all(text.as_bytes(), 0).unwrap();
        let long = CODEX.replace("failed Result_50%", &"kiwi 🥝 ".repeat(2000));

        for (name, tool, contents) in [
            ("codex.jsonl", HistoryTool::Codex, long.clone().into_bytes()),
            ("codex.jsonl.gz", HistoryTool::Codex, gzip(&long)),
            ("codex.jsonl.zst", HistoryTool::Codex, zstd(&long)),
            ("claude.jsonl", HistoryTool::ClaudeCode, CLAUDE.into()),
        ] {
            let path = home.path(name);
            std::fs::write(&path, contents).unwrap();
            let recording = Recording {
                session: ID.into(),
                subagent: None,
            };
            let file = session_file(path.into(), tool, recording, Source::Log).unwrap();
            let beginning = Checkpoint::start(tool, EventForm::Extended);
            let end = read(&file, &beginning, None, || false, |_| Ok(())).unwrap();
            let upload = |from: &Checkpoint, resume: &HistoryPosition| {
                uploaded(Upload {
                    file: file.clone(),
                    from: from.clone(),
                    resume: resume.clone(),
                    end: end.clone(),
                })
            };
            let (batches, ended) = upload(&beginning, &HistoryPosition::default());
            let pieces = |batches: &[Batch]| -> Vec<String> {
                batches
                    .iter()
                    .flat_map(|batch| batch.pieces.clone())
                    .collect()
            };
            let mut sent = &beginning;

            assert_eq!(ended, Ended::Complete);
            assert!(batches.len() > 4);
            assert_eq!(batches.last().unwrap().end, end.position);

            for (index, batch) in batches.iter().enumerate() {
                sent = batch.checkpoint.as_ref().unwrap_or(sent);
                assert!(sent.position.pieces <= batch.end.pieces);
                let (rest, ended) = upload(sent, &batch.end);

                assert_eq!(ended, Ended::Complete, "{name}");
                assert_eq!(pieces(&rest), pieces(&batches[index + 1..]), "{name}");
            }

            let elsewhere = HistoryPosition {
                pieces: 3,
                chain: end.position.chain.clone(),
            };
            let (none, ended) = upload(&beginning, &elsewhere);
            assert_eq!((none.len(), ended), (0, Ended::Diverged));
        }
    }
}
