use std::time::Duration;

const LONGEST_WITH_A_HUB: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seen {
    Steady,
    NotYetSteady,
    NoHub,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Keep,
    PutBackStopped,
    PutBackNeverSteady,
}

#[derive(Default)]
pub struct Trial {
    hub_there_since: Option<Duration>,
}

impl Trial {
    pub fn observe(&mut self, seen: Seen, now: Duration) -> Option<Verdict> {
        match seen {
            Seen::Steady => Some(Verdict::Keep),
            Seen::Stopped => Some(Verdict::PutBackStopped),
            Seen::NoHub => {
                self.hub_there_since = None;
                None
            }
            Seen::NotYetSteady => {
                let since = *self.hub_there_since.get_or_insert(now);

                (now.saturating_sub(since) >= LONGEST_WITH_A_HUB)
                    .then_some(Verdict::PutBackNeverSteady)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn after(steps: &[(Seen, u64)]) -> (Option<Verdict>, u64) {
        let mut trial = Trial::default();
        let mut now = 0;

        for &(seen, seconds) in steps {
            for _ in 0..seconds {
                if let Some(verdict) = trial.observe(seen, Duration::from_secs(now)) {
                    return (Some(verdict), now);
                }

                now += 1;
            }
        }

        (None, now)
    }

    #[test]
    fn a_steady_connection_keeps_the_new_version() {
        assert_eq!(
            after(&[(Seen::NotYetSteady, 125), (Seen::Steady, 1)]),
            (Some(Verdict::Keep), 125)
        );
    }

    #[test]
    fn ten_minutes_with_a_hub_and_no_steady_connection_put_the_old_version_back() {
        assert_eq!(
            after(&[(Seen::NotYetSteady, 700)]),
            (Some(Verdict::PutBackNeverSteady), 600)
        );
    }

    #[test]
    fn a_missing_hub_is_waited_for_and_its_return_starts_the_ten_minutes_again() {
        assert_eq!(after(&[(Seen::NoHub, 86_400)]), (None, 86_400));
        assert_eq!(
            after(&[
                (Seen::NotYetSteady, 500),
                (Seen::NoHub, 3_600),
                (Seen::NotYetSteady, 700)
            ]),
            (Some(Verdict::PutBackNeverSteady), 4_700)
        );
    }

    #[test]
    fn a_new_version_that_stops_is_replaced_at_once_even_without_a_hub() {
        assert_eq!(
            after(&[(Seen::NoHub, 50), (Seen::Stopped, 1)]),
            (Some(Verdict::PutBackStopped), 50)
        );
    }
}
