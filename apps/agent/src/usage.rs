use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::core_protocol::{LiveUsage, NetworkSpeed, SystemUsage};
use crate::cpu_temperature::read_cpu_celsius;
use crate::cpu_usage::{SystemTicks, read_ticks};
use crate::disks::read_disks;
use crate::memory_usage::read_memory_used;
use crate::network_usage::{Interfaces, read_interfaces, speed_between};
use crate::time::Utc;

const FIRST_SAMPLE: Duration = Duration::from_secs(1);

struct Counters {
    cpu: Option<SystemTicks>,
    network: Option<Interfaces>,
    read_at: Instant,
}

impl Counters {
    fn read() -> Self {
        Self {
            cpu: read_ticks(),
            network: read_interfaces(),
            read_at: Instant::now(),
        }
    }

    fn cpu_share_since(&self, previous: &Self) -> Option<f64> {
        self.cpu?.busy_share_since(previous.cpu?)
    }

    fn network_speed_since(&self, previous: &Self) -> Option<NetworkSpeed> {
        speed_between(
            previous.network.as_ref()?,
            self.network.as_ref()?,
            self.read_at - previous.read_at,
        )
    }
}

#[derive(Clone, Default)]
pub struct LiveUsageReader {
    last_counters: Arc<Mutex<Option<Counters>>>,
}

impl LiveUsageReader {
    async fn read_rates(&self) -> (Option<f64>, Option<NetworkSpeed>) {
        let last = self.last_counters.lock().unwrap().take();
        let previous = match last {
            Some(counters) => counters,
            None => {
                let counters = Counters::read();

                tokio::time::sleep(FIRST_SAMPLE).await;
                counters
            }
        };
        let current = Counters::read();
        let rates = (
            current.cpu_share_since(&previous),
            current.network_speed_since(&previous),
        );

        *self.last_counters.lock().unwrap() = Some(current);
        rates
    }

    pub async fn read(&self) -> LiveUsage {
        let (cpu_used_share, network_speed) = self.read_rates().await;
        let mut load = [0f64; 3];

        // SAFETY: `getloadavg` writes at most three samples.
        unsafe {
            libc::getloadavg(load.as_mut_ptr(), 3);
        }

        LiveUsage {
            cpu_used_share,
            memory_used_bytes: read_memory_used(),
            load_average: Some(load),
            network_speed,
            cpu_celsius: read_cpu_celsius(),
            gpu_used_share: crate::gpu_usage::read_gpu_used_share().await,
        }
    }
}

#[derive(Clone, Default)]
pub struct UsageReader {
    live: LiveUsageReader,
}

impl UsageReader {
    pub async fn read(&self) -> SystemUsage {
        SystemUsage {
            live: self.live.read().await,
            disks: read_disks().await,
            running_coding_agents: None,
            sampled_at: Utc::now(),
        }
    }
}
