use std::time::{Duration, Instant};

const LONGEST_STRETCH: Duration = Duration::from_secs(30);

const GIT_SHARE_OF_A_CORE: f64 = 0.05;
const SEARCH_SHARE_OF_TIME: f64 = 0.02;
const SHORTEST_SEARCH_PAUSE: Duration = Duration::from_secs(15);
const LONGEST_SEARCH_PAUSE: Duration = Duration::from_secs(30 * 60);

fn pause_after_reading(cost: Duration, interval: Duration) -> Duration {
    cost.div_f64(GIT_SHARE_OF_A_CORE)
        .clamp(interval, interval.max(LONGEST_STRETCH))
}

fn pause_after_search(cost: Duration) -> Duration {
    cost.div_f64(SEARCH_SHARE_OF_TIME)
        .clamp(SHORTEST_SEARCH_PAUSE, LONGEST_SEARCH_PAUSE)
}

pub fn pause_before_next_pass(
    cost: Duration,
    interval: Duration,
    read_everything: &Finished,
) -> Duration {
    pause_after_reading(cost, interval).min(read_everything.until_next_reading(interval))
}

#[derive(Clone, Copy)]
pub struct Finished {
    at: Instant,
    cost: Duration,
}

impl Finished {
    pub fn now(cost: Duration) -> Finished {
        Finished {
            at: Instant::now(),
            cost,
        }
    }

    pub fn until_next_reading(&self, interval: Duration) -> Duration {
        pause_after_reading(self.cost, interval).saturating_sub(self.at.elapsed())
    }

    pub fn until_next_search(&self) -> Duration {
        pause_after_search(self.cost).saturating_sub(self.at.elapsed())
    }
}

pub fn child_processor_time() -> Duration {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();

    if unsafe { libc::getrusage(libc::RUSAGE_CHILDREN, usage.as_mut_ptr()) } != 0 {
        return Duration::ZERO;
    }

    let usage = unsafe { usage.assume_init() };

    [usage.ru_utime, usage.ru_stime]
        .iter()
        .map(|time| {
            Duration::new(
                u64::try_from(time.tv_sec).unwrap_or(0),
                u32::try_from(time.tv_usec).unwrap_or(0) * 1_000,
            )
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pass_that_costs_more_waits_longer_up_to_thirty_seconds() {
        let seconds = Duration::from_secs;

        for (cost, interval, pause) in [
            (Duration::from_millis(100), seconds(10), seconds(10)),
            (Duration::from_millis(1_000), seconds(10), seconds(20)),
            (seconds(60), seconds(10), seconds(30)),
            (seconds(60), seconds(300), seconds(300)),
        ] {
            assert_eq!(pause_after_reading(cost, interval), pause);
        }
    }

    #[test]
    fn a_costly_pass_of_repositories_in_use_does_not_hold_up_the_quiet_ones() {
        let seconds = Duration::from_secs;
        let read_everything = Finished {
            at: Instant::now().checked_sub(seconds(20)).unwrap(),
            cost: seconds(60),
        };
        let pause = |cost| pause_before_next_pass(cost, seconds(10), &read_everything);

        assert!((seconds(9)..=seconds(10)).contains(&pause(seconds(1))));
    }
}
