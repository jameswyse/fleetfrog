use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use tokio::sync::watch;

use crate::log;

pub const PLACES_ASKED_AT_ONCE: usize = 16;
const ANSWER_LIMIT: Duration = Duration::from_secs(10);

static OVERDUE: LazyLock<watch::Sender<HashMap<String, usize>>> =
    LazyLock::new(|| watch::channel(HashMap::new()).0);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Silent;

pub const NOT_ANSWERING: &str =
    "The drive it's on isn't answering. Try again once the drive is back.";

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
    let mut reading = {
        let steps = steps.clone();

        tokio::task::spawn_blocking(move || read(&steps))
    };

    loop {
        let taken = steps.taken();

        match tokio::time::timeout(ANSWER_LIMIT, &mut reading).await {
            Ok(Ok(answer)) => return Ok(answer),
            Ok(Err(crashed)) => std::panic::resume_unwind(crashed.into_panic()),
            Err(_) if steps.taken() != taken => {}
            Err(_) => break,
        }
    }

    let place = place.to_string();

    mark_overdue(&place);
    tokio::spawn(async move {
        let _ = reading.await;

        mark_ended(&place);
    });

    Err(Silent)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[tokio::test(start_paused = true)]
    async fn a_silent_place_is_skipped_until_its_read_ends() {
        let place = "a drive that comes back";
        let (release, held) = mpsc::channel::<()>();
        let (first, ()) = tokio::join!(
            ask(place, move || held.recv()),
            tokio::time::advance(ANSWER_LIMIT)
        );

        assert_eq!(first, Err(Silent));
        assert_eq!(ask(place, || 1).await, Err(Silent));
        assert_eq!(ask("another drive", || 1).await, Ok(1));

        release.send(()).unwrap();
        until_answering(&[place.to_string()]).await;

        assert_eq!(ask(place, || 2).await, Ok(2));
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
