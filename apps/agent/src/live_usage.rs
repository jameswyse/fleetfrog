use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::Instant;

use crate::core_protocol::CoreRequest;
use crate::hub::rpc::HubClient;
use crate::log;
use crate::usage::LiveUsageReader;

const SHORTEST_INTERVAL: Duration = Duration::from_secs(1);

pub async fn report(client: Arc<HubClient>, mut wanted: watch::Receiver<Option<u64>>) {
    loop {
        let interval = *wanted.borrow_and_update();

        match interval {
            None => {
                if wanted.changed().await.is_err() {
                    return;
                }
            }
            Some(seconds) => {
                let interval = Duration::from_secs(seconds).max(SHORTEST_INTERVAL);

                tokio::select! {
                    () = report_every(interval, &client) => {}
                    changed = wanted.changed() => {
                        if changed.is_err() {
                            return;
                        }
                    }
                }
            }
        }
    }
}

async fn report_every(interval: Duration, client: &HubClient) {
    let reader = LiveUsageReader::default();
    let mut failing = false;

    loop {
        let due = Instant::now() + interval;
        let usage = reader.read().await;

        match client.call(CoreRequest::ReportLiveUsage { usage }).await {
            Ok(_) => failing = false,
            Err(error) if !failing => {
                failing = true;
                log::warning("Could not report live usage", error);
            }
            Err(_) => {}
        }

        tokio::time::sleep_until(due).await;
    }
}
