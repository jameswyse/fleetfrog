use std::time::Duration;

const FIRST_BATCH: usize = 8 * 1024;
const SMALLEST_BATCH: usize = 4 * 1024;
const LARGEST_BATCH: usize = 224 * 1024;
const QUICK_REPLY: Duration = Duration::from_millis(1500);
const SLOW_REPLY: Duration = Duration::from_secs(3);
const AIMED_REPLY: Duration = Duration::from_secs(2);

pub struct Pace {
    batch_bytes: usize,
    unanswered: bool,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            batch_bytes: FIRST_BATCH,
            unanswered: false,
        }
    }
}

impl Pace {
    pub fn batch_bytes(&mut self) -> usize {
        if std::mem::take(&mut self.unanswered) {
            self.batch_bytes = (self.batch_bytes / 2).max(SMALLEST_BATCH);
        }
        self.batch_bytes
    }

    pub fn sending(&mut self) {
        self.unanswered = true;
    }

    pub fn answered(&mut self, sent: usize, after: Duration) {
        self.unanswered = false;

        if after > SLOW_REPLY {
            let aimed = sent as f64 * AIMED_REPLY.as_secs_f64() / after.as_secs_f64();

            self.batch_bytes = (aimed as usize).clamp(SMALLEST_BATCH, self.batch_bytes);
        } else if after < QUICK_REPLY && sent >= self.batch_bytes / 2 {
            self.batch_bytes = (self.batch_bytes * 2).min(LARGEST_BATCH);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{FIRST_BATCH, LARGEST_BATCH, Pace, SMALLEST_BATCH};

    fn send_batches(pace: &mut Pace, bytes_per_second: f64, delay: f64) -> Duration {
        let mut taken = Duration::ZERO;

        for _ in 0..12 {
            let bytes = pace.batch_bytes();

            taken = Duration::from_secs_f64(bytes as f64 / bytes_per_second + delay);
            pace.sending();
            pace.answered(bytes, taken);
        }

        taken
    }

    #[test]
    fn a_batch_never_holds_the_connection_for_long_at_any_speed() {
        for (kilobits, delay) in [(16.0, 0.6), (64.0, 0.3), (128.0, 0.0), (512.0, 0.3)] {
            let mut pace = Pace::default();
            let taken = send_batches(&mut pace, kilobits * 125.0, delay).as_secs_f64();

            assert!((1.0..=3.0).contains(&taken), "{kilobits} kbit/s: {taken}");
        }

        let mut pace = Pace::default();
        send_batches(&mut pace, 10e6, 0.3);
        assert_eq!(pace.batch_bytes(), LARGEST_BATCH);
        assert!(send_batches(&mut pace, 8000.0, 0.3).as_secs_f64() <= 3.0);
    }

    #[test]
    fn a_batch_that_gets_no_reply_halves_the_next_one() {
        let mut pace = Pace::default();

        pace.sending();
        assert_eq!(pace.batch_bytes(), FIRST_BATCH / 2);
        assert_eq!(pace.batch_bytes(), FIRST_BATCH / 2);
        for _ in 0..5 {
            pace.sending();
            pace.batch_bytes();
        }
        assert_eq!(pace.batch_bytes(), SMALLEST_BATCH);
    }

    #[test]
    fn a_small_batch_says_nothing_about_a_larger_one() {
        let mut pace = Pace::default();

        pace.sending();
        pace.answered(300, Duration::from_millis(5));
        assert_eq!(pace.batch_bytes(), FIRST_BATCH);
    }
}
