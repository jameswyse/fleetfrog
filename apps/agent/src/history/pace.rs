use std::time::Duration;

use crate::hub::rpc::Sent;

const FIRST_BATCH: usize = 8 * 1024;
const SMALLEST_BATCH: usize = 4 * 1024;
const LARGEST_BATCH: usize = 224 * 1024;
const QUICK_REPLY: Duration = Duration::from_millis(1500);
const SLOW_REPLY: Duration = Duration::from_secs(3);
const AIMED_REPLY: Duration = Duration::from_secs(2);
const RATIO_FALL: f64 = 0.1;
const LOWEST_RATIO: f64 = 0.125;

pub struct Pace {
    batch_bytes: usize,
    ratio: Option<f64>,
    unanswered: bool,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            batch_bytes: FIRST_BATCH,
            ratio: None,
            unanswered: false,
        }
    }
}

impl Pace {
    pub fn batch_bytes(&mut self) -> usize {
        if std::mem::take(&mut self.unanswered) {
            self.batch_bytes = (self.batch_bytes / 2).max(SMALLEST_BATCH);
            self.ratio = None;
        }
        (self.batch_bytes as f64 / self.ratio.unwrap_or(1.0).max(LOWEST_RATIO)) as usize
    }

    pub fn sending(&mut self) {
        self.unanswered = true;
    }

    pub fn answered(&mut self, sent: Sent, after: Duration) {
        self.unanswered = false;

        if sent.message_bytes >= SMALLEST_BATCH {
            let ratio = sent.wire_bytes as f64 / sent.message_bytes as f64;

            self.ratio = Some(self.ratio.map_or(ratio, |known| {
                ratio.max(known + (ratio - known) * RATIO_FALL)
            }));
        }

        let sent = sent.wire_bytes;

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
    use crate::hub::rpc::Sent;

    fn plain(bytes: usize) -> Sent {
        Sent {
            message_bytes: bytes,
            wire_bytes: bytes,
        }
    }

    fn send_batches(pace: &mut Pace, bytes_per_second: f64, delay: f64) -> Duration {
        let mut taken = Duration::ZERO;

        for _ in 0..12 {
            let bytes = pace.batch_bytes();

            taken = Duration::from_secs_f64(bytes as f64 / bytes_per_second + delay);
            pace.sending();
            pace.answered(plain(bytes), taken);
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
        pace.answered(plain(300), Duration::from_millis(5));
        assert_eq!(pace.batch_bytes(), FIRST_BATCH);
    }

    #[test]
    fn text_that_suddenly_stops_compressing_still_arrives_over_a_slow_link() {
        let bytes_per_second = 8000.0;
        let mut pace = Pace::default();

        for _ in 0..6 {
            let message_bytes = pace.batch_bytes();
            let wire_bytes = message_bytes / 120;

            pace.sending();
            pace.answered(
                Sent {
                    message_bytes,
                    wire_bytes,
                },
                Duration::from_secs_f64(wire_bytes as f64 / bytes_per_second + 0.3),
            );
        }

        assert!(pace.batch_bytes() as f64 / bytes_per_second < 30.0);
        pace.sending();
        assert_eq!(pace.batch_bytes(), FIRST_BATCH / 2);
    }

    #[test]
    fn a_batch_holds_more_text_the_smaller_it_compresses_without_taking_longer_to_send() {
        let bytes_per_second = 8000.0;
        let mut pace = Pace::default();
        let mut longest: f64 = 0.0;
        let mut text = 0;

        for ratio in [[0.25; 20], [0.1; 20], [0.25; 20]].concat() {
            let message_bytes = pace.batch_bytes();
            let wire_bytes = (message_bytes as f64 * ratio) as usize;
            let taken = wire_bytes as f64 / bytes_per_second + 0.3;

            pace.sending();
            pace.answered(
                Sent {
                    message_bytes,
                    wire_bytes,
                },
                Duration::from_secs_f64(taken),
            );
            longest = longest.max(taken);
            text = message_bytes;
        }

        assert!(text > 25 * 1024, "{text}");
        assert!(longest < 6.0, "{longest}");
    }
}
