use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{Mutex, watch};

const LONGEST_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Default)]
pub struct ProgramReports(Arc<Mutex<()>>);

impl ProgramReports {
    pub async fn send<T: Send + 'static>(
        &self,
        allowed: &watch::Receiver<bool>,
        report: impl Future<Output = T> + Send + 'static,
    ) -> Option<T> {
        let sending = self.0.clone();
        let allowed = allowed.clone();

        tokio::spawn(async move {
            let _sending = sending.lock().await;
            let still_allowed = *allowed.borrow();

            if still_allowed {
                Some(report.await)
            } else {
                None
            }
        })
        .await
        .ok()
        .flatten()
    }

    pub async fn finish(&self) {
        let _ = tokio::time::timeout(LONGEST_WAIT, self.0.lock()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;
    use tokio::sync::oneshot;

    #[tokio::test]
    async fn turning_reports_off_waits_for_the_one_being_sent_and_sends_no_more() {
        let reports = ProgramReports::default();
        let (allow, allowed) = watch::channel(true);
        let (started, has_started) = oneshot::channel();
        let (answer, answered) = oneshot::channel::<()>();
        let abandoned = tokio::spawn({
            let (reports, allowed) = (reports.clone(), allowed.clone());
            async move {
                reports
                    .send(&allowed, async move {
                        started.send(()).unwrap();
                        answered.await
                    })
                    .await
            }
        });

        has_started.await.unwrap();
        allow.send_replace(false);
        abandoned.abort();
        assert!(abandoned.await.unwrap_err().is_cancelled());

        let mut finished = Box::pin(reports.finish());
        assert_eq!((&mut finished).now_or_never(), None);
        answer.send(()).unwrap();
        finished.await;

        assert_eq!(reports.send(&allowed, async { "late" }).await, None);
    }

    #[tokio::test(start_paused = true)]
    async fn an_unanswered_report_only_delays_turning_reports_off() {
        let reports = ProgramReports::default();
        let (_allow, allowed) = watch::channel(true);
        let sending = tokio::spawn({
            let reports = reports.clone();
            async move { reports.send(&allowed, std::future::pending::<()>()).await }
        });
        tokio::task::yield_now().await;
        tokio::task::yield_now().await;

        let start = tokio::time::Instant::now();
        reports.finish().await;
        assert_eq!(start.elapsed(), LONGEST_WAIT);
        sending.abort();
    }
}
