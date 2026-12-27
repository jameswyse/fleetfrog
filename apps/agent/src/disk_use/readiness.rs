use crate::cpu_usage::processor_time;
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Readiness {
    previously_idle: bool,
    previous: Option<(Instant, Duration)>,
}

impl Readiness {
    pub async fn sample(&mut self, cpu_used_share: Option<f64>) -> bool {
        let processors = unsafe { libc::sysconf(libc::_SC_NPROCESSORS_ONLN) };
        let now = Instant::now();
        let used = processor_time(libc::RUSAGE_SELF);
        let agent_share = self
            .previous
            .replace((now, used))
            .map_or(0.0, |(at, before)| {
                let capacity = now.duration_since(at).as_secs_f64() * processors as f64;
                if capacity > 0.0 {
                    used.saturating_sub(before).as_secs_f64() / capacity
                } else {
                    0.0
                }
            });
        self.idle(cpu_used_share, agent_share) && on_external_power().await
    }

    fn idle(&mut self, cpu_used_share: Option<f64>, agent_share: f64) -> bool {
        let idle = cpu_used_share.is_some_and(|share| share >= 0.0 && share - agent_share < 0.2);
        let was_idle = std::mem::replace(&mut self.previously_idle, idle);
        was_idle && idle
    }
}

#[cfg(target_os = "macos")]
async fn on_external_power() -> bool {
    crate::process::run_tool("/usr/bin/pmset", "/", &["-g", "batt"])
        .await
        .is_ok_and(|output| on_ac_power(&output))
}

#[cfg(any(test, target_os = "macos"))]
fn on_ac_power(output: &str) -> bool {
    output.lines().next() == Some("Now drawing from 'AC Power'")
}

#[cfg(target_os = "linux")]
async fn on_external_power() -> bool {
    external_supply(std::path::Path::new("/sys/class/power_supply")).unwrap_or(false)
}

#[cfg(any(test, target_os = "linux"))]
fn external_supply(directory: &std::path::Path) -> std::io::Result<bool> {
    use std::fs;

    let mut has_battery = false;
    let mut plugged_in = false;
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        if fs::read_to_string(path.join("scope")).is_ok_and(|scope| scope.trim() == "Device") {
            continue;
        }

        match fs::read_to_string(path.join("type"))?.trim() {
            "Battery" | "UPS" => {
                has_battery = true;
                match fs::read_to_string(path.join("status"))?.trim() {
                    "Discharging" => return Ok(false),
                    "Charging" => plugged_in = true,
                    _ => {}
                }
            }
            _ => {
                plugged_in |= fs::read_to_string(path.join("online"))
                    .is_ok_and(|online| online.trim() == "1");
            }
        }
    }

    Ok(!has_battery || plugged_in)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;
    use std::fs;
    use std::path::Path;

    #[test]
    fn idle_requires_two_quiet_samples_after_a_busy_or_unknown_reading() {
        let mut readiness = Readiness::default();
        for interrupt in [None, Some(0.2), Some(0.9)] {
            assert!(!readiness.idle(Some(0.1), 0.0));
            assert!(readiness.idle(Some(0.12), 0.0));
            assert!(!readiness.idle(interrupt, 0.0));
        }
    }

    #[test]
    fn one_core_of_disk_walk_on_four_cores_does_not_interrupt_itself() {
        let mut readiness = Readiness::default();
        assert!(!readiness.idle(Some(0.01), 0.0));
        assert!(readiness.idle(Some(0.01), 0.0));
        assert!(readiness.idle(Some(0.26), 0.25));
        assert!(!readiness.idle(Some(0.51), 0.25));
    }

    #[test]
    fn only_mains_power_qualifies_on_a_mac() {
        assert!(on_ac_power(
            "Now drawing from 'AC Power'\n -InternalBattery-0"
        ));
        assert!(!on_ac_power("Now drawing from 'Battery Power'\n"));
        assert!(!on_ac_power(""));
    }

    #[test]
    fn desktop_and_plugged_in_laptop_can_measure_but_discharging_and_unknown_cannot() {
        let home = Sandbox::new();
        let supplies = home.path("supplies");
        let ready = || external_supply(Path::new(&supplies)).unwrap_or(false);
        assert!(!ready());
        fs::create_dir(&supplies).unwrap();
        assert!(ready());
        fs::create_dir(home.path("supplies/BAT0")).unwrap();
        fs::write(home.path("supplies/BAT0/type"), "Battery\n").unwrap();
        assert!(!ready());
        fs::write(home.path("supplies/BAT0/status"), "Full\n").unwrap();
        assert!(!ready());
        fs::create_dir(home.path("supplies/AC")).unwrap();
        fs::write(home.path("supplies/AC/type"), "Mains\n").unwrap();
        fs::write(home.path("supplies/AC/online"), "1\n").unwrap();
        assert!(ready());
        fs::write(home.path("supplies/BAT0/status"), "Discharging\n").unwrap();
        assert!(!ready());
        fs::write(home.path("supplies/BAT0/scope"), "Device\n").unwrap();
        assert!(ready());
    }
}
