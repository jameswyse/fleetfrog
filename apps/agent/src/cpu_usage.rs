#[cfg(unix)]
use std::time::Duration;

pub trait TickCounter: Copy {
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
pub struct ProcessorTicks<Counter> {
    busy: Counter,
    idle: Counter,
}

impl<Counter: TickCounter> ProcessorTicks<Counter> {
    pub fn busy_share_since(self, previous: Self) -> Option<f64> {
        let busy = self.busy.ticks_since(previous.busy);
        let total = busy + self.idle.ticks_since(previous.idle);

        (total > 0).then(|| busy as f64 / total as f64)
    }
}

#[cfg(not(target_os = "macos"))]
pub type SystemTicks = ProcessorTicks<u64>;

#[cfg(target_os = "macos")]
pub type SystemTicks = ProcessorTicks<u32>;

#[cfg(target_os = "linux")]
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

#[cfg(target_os = "linux")]
pub fn read_ticks() -> Option<SystemTicks> {
    parse_proc_stat(&std::fs::read_to_string("/proc/stat").ok()?)
}

#[cfg(target_os = "macos")]
pub fn read_ticks() -> Option<SystemTicks> {
    let mut load = libc::host_cpu_load_info {
        cpu_ticks: [0; libc::CPU_STATE_MAX as usize],
    };
    let mut count = libc::HOST_CPU_LOAD_INFO_COUNT;

    let result = unsafe {
        libc::host_statistics(
            crate::mach_host::mach_host(),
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

#[cfg(windows)]
pub fn read_ticks() -> Option<SystemTicks> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetActiveProcessorGroupCount, GetSystemTimes};

    let covers_every_processor = unsafe { GetActiveProcessorGroupCount() } == 1;

    if !covers_every_processor {
        return None;
    }

    let mut times = [FILETIME::default(); 3];
    let [idle, kernel, user] = &mut times;

    if unsafe { GetSystemTimes(idle, kernel, user) } == 0 {
        return None;
    }

    let [idle, kernel_and_idle, user] =
        times.map(|time| u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime));

    Some(ProcessorTicks {
        busy: kernel_and_idle.saturating_sub(idle) + user,
        idle,
    })
}

#[cfg(unix)]
pub fn read_load_average() -> Option<[f64; 3]> {
    let mut load = [0f64; 3];

    // SAFETY: `getloadavg` writes at most three samples.
    unsafe {
        libc::getloadavg(load.as_mut_ptr(), 3);
    }

    Some(load)
}

#[cfg(windows)]
pub fn read_load_average() -> Option<[f64; 3]> {
    None
}

#[cfg(unix)]
pub fn processor_time(who: libc::c_int) -> Duration {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();

    if unsafe { libc::getrusage(who, usage.as_mut_ptr()) } != 0 {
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

    #[cfg(target_os = "linux")]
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
