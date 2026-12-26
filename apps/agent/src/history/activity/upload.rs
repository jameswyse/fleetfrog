use std::io;

use serde_json::Value;
use tokio::sync::mpsc;

use super::super::sources::SessionFile;
use super::super::transcript::{Checkpoint, Reading, read};
use super::super::upload::Ended;
use crate::protocol::ActivityPosition;

const BATCH_ROWS: usize = 2000;

pub struct Batch {
    pub from: ActivityPosition,
    pub to: ActivityPosition,
    pub rows: Vec<Value>,
    pub checkpoint: Option<Checkpoint>,
}

impl Batch {
    fn starting(from: ActivityPosition) -> Self {
        Self {
            to: from.clone(),
            from,
            rows: Vec::new(),
            checkpoint: None,
        }
    }
}

pub struct ActivityUpload {
    pub file: SessionFile,
    pub from: Checkpoint,
    pub resume: ActivityPosition,
    pub end: Checkpoint,
}

impl ActivityUpload {
    pub fn read_batches(
        self,
        stopped: impl Fn() -> bool,
        mut sizes: mpsc::Receiver<usize>,
        batches: mpsc::Sender<Batch>,
    ) -> io::Result<(Ended, Checkpoint)> {
        let Self {
            file,
            mut from,
            resume,
            end,
        } = self;
        from.skill_coverage.clone_from(&end.skill_coverage);
        let started = from.activity.as_ref().map(|activity| &activity.position);
        let mut reached = started.is_some_and(|start| start.rows == resume.rows);
        let mut diverged = reached && started.is_some_and(|start| start.chain != resume.chain);

        if diverged {
            return Ok((Ended::Diverged, end));
        }

        let mut batch = Batch::starting(resume.clone());
        let mut size = None;
        let mut bytes = 0;
        let mut unsaved = false;
        let send = |batch| {
            batches
                .blocking_send(batch)
                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
        };
        let visit = |reading: Reading<'_>| match reading {
            Reading::Piece(_) => Ok(()),
            Reading::RowEnd(checkpoint) => {
                if std::mem::take(&mut unsaved) {
                    batch.checkpoint = Some(checkpoint.clone());
                }
                Ok(())
            }
            Reading::Activity { after, .. } if !reached => {
                reached = after.rows == resume.rows;
                diverged = reached && after.chain != resume.chain;

                if diverged {
                    Err(io::ErrorKind::InvalidData.into())
                } else {
                    Ok(())
                }
            }
            Reading::Activity { row, after } => {
                let encoded = row.to_string().len() + 1;
                let limit = match size {
                    Some(size) => size,
                    None => *size.insert(
                        sizes
                            .blocking_recv()
                            .ok_or(io::Error::from(io::ErrorKind::BrokenPipe))?,
                    ),
                };

                if !batch.rows.is_empty()
                    && (bytes + encoded > limit || batch.rows.len() == BATCH_ROWS)
                {
                    batch.to.events = batch.to.events.min(end.events.saturating_sub(1));

                    let next = Batch::starting(batch.to.clone());

                    send(std::mem::replace(&mut batch, next))?;
                    size = None;
                    bytes = 0;
                }

                batch.rows.push(row);
                bytes += encoded;
                batch.to.clone_from(after);
                unsaved = true;
                Ok(())
            }
        };
        let finished = read(&file, &from, Some(end.offset), stopped, visit);

        if diverged {
            return Ok((Ended::Diverged, end));
        }

        let finished = finished?;

        if finished.position != end.position {
            return Ok((Ended::Changed, end));
        }

        let Some(activity) = &finished.activity else {
            return Err(io::ErrorKind::ResourceBusy.into());
        };

        if !reached {
            return Ok((Ended::Diverged, end));
        }

        batch.to.clone_from(&activity.position);

        if batch.to != batch.from {
            batch.checkpoint = None;
            send(batch)?;
        }

        Ok((Ended::Complete, finished))
    }
}
