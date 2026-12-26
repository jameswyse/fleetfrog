use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;

use crate::log;

pub const PLACES_ASKED_AT_ONCE: usize = 16;
const ANSWER_LIMIT: Duration = Duration::from_secs(10);

static OVERDUE: LazyLock<watch::Sender<HashMap<String, usize>>> =
    LazyLock::new(|| watch::channel(HashMap::new()).0);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Silent;

pub const NOT_ANSWERING: &str = "The folder is unavailable. Reconnect the drive or check that the agent can still read the folder.";

#[derive(Default)]
pub struct Steps(AtomicU64);

impl Steps {
    pub fn advance(&self) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }

    fn taken(&self) -> u64 {
        self.0.load(Ordering::Relaxed)
    }
}

fn mark_overdue(place: &str) {
    OVERDUE.send_modify(|overdue| {
        if overdue.is_empty() {
            log::warning_only(&format!(
                "{place} isn't answering. The agent skips each place that doesn't answer until it does"
            ));
        }

        *overdue.entry(place.to_string()).or_default() += 1;
    });
}

fn mark_ended(place: &str) {
    OVERDUE.send_modify(|overdue| {
        if let Some(reads) = overdue.get_mut(place) {
            *reads -= 1;

            if *reads == 0 {
                overdue.remove(place);
            }
        }

        if overdue.is_empty() {
            log::info("Every place the agent reads answers again");
        }
    });
}

const DRIVE_ERRORS: &[i32] = &[
    libc::EIO,
    libc::EACCES,
    libc::EPERM,
    libc::ENXIO,
    libc::ENODEV,
    libc::ENOTCONN,
    libc::ESTALE,
    libc::ETIMEDOUT,
    libc::EHOSTDOWN,
    libc::EHOSTUNREACH,
];

pub fn drive_failed(error: &std::io::Error) -> bool {
    error
        .raw_os_error()
        .is_some_and(|code| DRIVE_ERRORS.contains(&code))
}

pub fn drive_error_message(line: &str) -> bool {
    let Some((_, reason)) = line.rsplit_once(": ") else {
        return false;
    };
    DRIVE_ERRORS.iter().any(|&code| {
        let message = std::io::Error::from_raw_os_error(code).to_string();
        message
            .split_once(" (os error ")
            .is_some_and(|(text, _)| reason == text)
    })
}

pub fn answered<Read>(read: std::io::Result<Read>) -> Result<Option<Read>, Silent> {
    match read {
        Ok(read) => Ok(Some(read)),
        Err(error) if drive_failed(&error) => Err(Silent),
        Err(_) => Ok(None),
    }
}

pub fn is_silent(place: &str) -> bool {
    OVERDUE.borrow().contains_key(place)
}

pub async fn until_answering(places: &[String]) {
    let _ = OVERDUE
        .subscribe()
        .wait_for(|overdue| !places.iter().any(|place| overdue.contains_key(place)))
        .await;
}

pub async fn ask<Answer: Send + 'static>(
    place: &str,
    read: impl FnOnce() -> Answer + Send + 'static,
) -> Result<Answer, Silent> {
    ask_in_steps(place, move |_| read()).await
}

pub async fn ask_in_steps<Answer: Send + 'static>(
    place: &str,
    read: impl FnOnce(&Steps) -> Answer + Send + 'static,
) -> Result<Answer, Silent> {
    if is_silent(place) {
        return Err(Silent);
    }

    let steps = Arc::new(Steps::default());
    let reading = {
        let steps = steps.clone();

        tokio::task::spawn_blocking(move || read(&steps))
    };
    let (sender, answer) = oneshot::channel();

    tokio::spawn(follow(place.to_string(), reading, steps, sender));
    answer.await.map_err(|_| Silent)
}

async fn follow<Answer>(
    place: String,
    mut reading: JoinHandle<Answer>,
    steps: Arc<Steps>,
    answer: oneshot::Sender<Answer>,
) {
    loop {
        let taken = steps.taken();

        match tokio::time::timeout(ANSWER_LIMIT, &mut reading).await {
            Ok(read) => {
                if let Ok(read) = read {
                    let _ = answer.send(read);
                }

                return;
            }
            Err(_) if steps.taken() != taken => {}
            Err(_) => break,
        }
    }

    mark_overdue(&place);
    drop(answer);

    let _ = reading.await;

    mark_ended(&place);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[tokio::test(start_paused = true)]
    async fn a_silent_place_is_skipped_until_its_read_ends() {
        let place = "a drive that comes back";
        let (release, held) = mpsc::channel::<()>();
        let (first, ()) = tokio::join!(ask(place, move || held.recv()), async {
            tokio::task::yield_now().await;
            tokio::time::advance(ANSWER_LIMIT).await;
        });

        assert_eq!(first, Err(Silent));
        assert_eq!(ask(place, || 1).await, Err(Silent));
        assert_eq!(ask("another drive", || 1).await, Ok(1));

        release.send(()).unwrap();
        until_answering(&[place.to_string()]).await;

        assert_eq!(ask(place, || 2).await, Ok(2));
    }

    #[tokio::test(start_paused = true)]
    async fn a_read_nobody_waits_for_any_more_still_marks_its_place_silent() {
        let place = "a drive asked by a scan that ended";
        let (_release, held) = mpsc::channel::<()>();

        tokio::select! {
            biased;
            _ = ask(place, move || held.recv()) => panic!("a stuck read answered"),
            () = tokio::task::yield_now() => {}
        }

        tokio::time::advance(ANSWER_LIMIT).await;
        tokio::task::yield_now().await;

        assert!(is_silent(place));
    }

    #[tokio::test(start_paused = true)]
    async fn a_long_read_that_advances_is_not_silent() {
        let (go_on, goes_on) = mpsc::channel::<()>();
        let (took_step, step_taken) = mpsc::channel();
        let read = ask_in_steps("a slow drive", move |steps| {
            while goes_on.recv().is_ok() {
                steps.advance();
                took_step.send(()).unwrap();
            }

            "read"
        });
        let slowly = async move {
            for _ in 0..4 {
                go_on.send(()).unwrap();
                step_taken.recv().unwrap();
                tokio::time::advance(ANSWER_LIMIT * 3 / 4).await;
            }
        };
        let (read, ()) = tokio::join!(read, slowly);

        assert_eq!(read, Ok("read"));
    }
}
