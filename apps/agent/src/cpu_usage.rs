use std::sync::{Arc, Mutex};
use std::time::Duration;

const FIRST_SAMPLE: Duration = Duration::from_secs(1);

trait TickCounter: Copy {
    fn ticks_since(self, previous: Self) -> u64;
}

impl TickCounter for u32 {
    fn ticks_since(self, previous: Self) -> u64 {
        self.wrapping_sub(previous).into()
    }
}

impl TickCounter for u64 {
    fn ticks_since(self, previous: Self) -> u64 {
        self.saturating_sub(previous)
    }
}

#[derive(Clone, Copy)]
struct ProcessorTicks<Counter> {
    busy: Counter,
    idle: Counter,
}

impl<Counter: TickCounter> ProcessorTicks<Counter> {
    fn busy_share_since(self, previous: Self) -> Option<f64> {
        let busy = self.busy.ticks_since(previous.busy);
        let total = busy + self.idle.ticks_since(previous.idle);

        (total > 0).then(|| busy as f64 / total as f64)
    }
}

#[cfg(not(target_os = "macos"))]
type SystemTicks = ProcessorTicks<u64>;

#[cfg(target_os = "macos")]
type SystemTicks = ProcessorTicks<u32>;

#[cfg(not(target_os = "macos"))]
fn parse_proc_stat(text: &str) -> Option<SystemTicks> {
    let fields = text
        .lines()
        .next()?
        .strip_prefix("cpu ")?
        .split_whitespace()
        .map(|field| field.parse().ok())
        .collect::<Option<Vec<u64>>>()?;
    let [user, nice, system, idle, iowait, irq, softirq, steal, ..] = fields[..] else {
        return None;
    };

    Some(ProcessorTicks {
        busy: user + nice + system + irq + softirq + steal,
        idle: idle + iowait,
    })
}

#[cfg(not(target_os = "macos"))]
fn read_ticks() -> Option<SystemTicks> {
    parse_proc_stat(&std::fs::read_to_string("/proc/stat").ok()?)
}

#[cfg(target_os = "macos")]
fn read_ticks() -> Option<SystemTicks> {
    use std::sync::LazyLock;

    #[expect(
        deprecated,
        reason = "libc points to the mach2 crate, which would be a new dependency for one function"
    )]
    // SAFETY: `mach_host_self` takes no arguments and returns a send right to the host port.
    static HOST: LazyLock<libc::mach_port_t> = LazyLock::new(|| unsafe { libc::mach_host_self() });

    let mut load = libc::host_cpu_load_info {
        cpu_ticks: [0; libc::CPU_STATE_MAX as usize],
    };
    let mut count = libc::HOST_CPU_LOAD_INFO_COUNT;

    // SAFETY: `host_statistics` writes at most `count` integers, which is the struct's length.
    let result = unsafe {
        libc::host_statistics(
            *HOST,
            libc::HOST_CPU_LOAD_INFO,
            (&raw mut load).cast(),
            &mut count,
        )
    };

    (result == libc::KERN_SUCCESS).then(|| {
        let ticks = |state: libc::c_int| load.cpu_ticks[state as usize];

        ProcessorTicks {
            busy: ticks(libc::CPU_STATE_USER)
                .wrapping_add(ticks(libc::CPU_STATE_SYSTEM))
                .wrapping_add(ticks(libc::CPU_STATE_NICE)),
            idle: ticks(libc::CPU_STATE_IDLE),
        }
    })
}

#[derive(Clone, Default)]
pub struct CpuUsage(Arc<Mutex<Option<SystemTicks>>>);

impl CpuUsage {
    pub async fn share_since_last_read(&self) -> Option<f64> {
        let last = *self.0.lock().unwrap();
        let previous = match last {
            Some(ticks) => ticks,
            None => {
                let ticks = read_ticks()?;

                tokio::time::sleep(FIRST_SAMPLE).await;
                ticks
            }
        };
        let current = read_ticks()?;

        *self.0.lock().unwrap() = Some(current);
        current.busy_share_since(previous)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn counts_iowait_as_idle_and_guest_time_once() {
        let before = parse_proc_stat(
            "cpu  1000 100 500 8000 400 10 20 30 600 50\ncpu0 1 2 3 4 5 6 7 8 9 10\nintr 5\n",
        )
        .unwrap();
        let after = parse_proc_stat("cpu  1100 110 530 8600 500 15 25 80 690 60\n").unwrap();

        assert_eq!(after.busy_share_since(before), Some(200.0 / 900.0));
        assert!(parse_proc_stat("intr 5\n").is_none());
    }

    #[test]
    fn keeps_the_share_when_32_bit_counters_wrap() {
        let before = ProcessorTicks {
            busy: u32::MAX - 9,
            idle: u32::MAX - 49,
        };
        let after = ProcessorTicks { busy: 15, idle: 25 };

        assert_eq!(after.busy_share_since(before), Some(0.25));
    }

    #[test]
    fn reads_as_fully_busy_when_linux_idle_time_steps_back() {
        let before = ProcessorTicks {
            busy: 100u64,
            idle: 50,
        };
        let after = ProcessorTicks {
            busy: 150,
            idle: 49,
        };

        assert_eq!(after.busy_share_since(before), Some(1.0));
    }
}
