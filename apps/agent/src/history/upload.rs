use std::io;

use tokio::sync::mpsc;

use super::sources::SessionFile;
use super::transcript::{Checkpoint, Piece, read};
use crate::protocol::HistoryPosition;

const BATCH_BYTES: usize = 224 * 1024;
const BATCH_PIECES: usize = 64;

pub struct Batch {
    pub start: HistoryPosition,
    pub end: HistoryPosition,
    pub pieces: Vec<String>,
}

pub struct Upload {
    pub file: SessionFile,
    pub from: Checkpoint,
    pub resume: HistoryPosition,
    pub end: Checkpoint,
}

impl Upload {
    pub fn read_batches(
        self,
        stopped: impl Fn() -> bool,
        sender: mpsc::Sender<Batch>,
    ) -> io::Result<()> {
        let mut batch: Option<Batch> = None;
        let mut bytes = 0;
        let send = |batch| {
            sender
                .blocking_send(batch)
                .map_err(|_| io::ErrorKind::BrokenPipe)
        };
        let visit = |piece: Piece<'_>| {
            if piece.before.pieces < self.resume.pieces {
                return Ok(());
            }
            if piece.before.pieces == self.resume.pieces && *piece.before != self.resume {
                return Err(io::ErrorKind::InvalidData.into());
            }

            let encoded = serde_json::to_string(piece.text)?.len() + 1;

            if let Some(full) = batch.take_if(|batch| {
                bytes + encoded > BATCH_BYTES || batch.pieces.len() == BATCH_PIECES
            }) {
                send(full)?;
                bytes = 0;
            }

            let batch = batch.get_or_insert_with(|| Batch {
                start: piece.before.clone(),
                end: piece.before.clone(),
                pieces: Vec::new(),
            });

            batch.pieces.push(piece.text.to_owned());
            batch.end.clone_from(piece.after);
            bytes += encoded;
            Ok(())
        };
        let end = read(
            &self.file,
            &self.from,
            Some(self.end.offset),
            stopped,
            visit,
        )?;

        if end != self.end {
            return Err(io::ErrorKind::InvalidData.into());
        }

        batch.map_or(Ok(()), |last| Ok(send(last)?))
    }
}
