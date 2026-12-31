use std::sync::Arc;

use tokio::sync::watch;

/// A signal that stops whatever waits on it: a cancelled action, or a session that is ending.
#[derive(Clone)]
pub struct Cancel {
    own: Arc<watch::Sender<bool>>,
    /// Signals that cancel this one too, such as the session an action runs in.
    ancestors: Vec<Arc<watch::Sender<bool>>>,
}

impl Default for Cancel {
    fn default() -> Cancel {
        Cancel::new()
    }
}

impl Cancel {
    pub fn new() -> Cancel {
        Cancel {
            own: Arc::new(watch::channel(false).0),
            ancestors: Vec::new(),
        }
    }

    /// A signal cancelled by its own `cancel` or by this one's.
    pub fn child(&self) -> Cancel {
        let mut ancestors = self.ancestors.clone();

        ancestors.push(self.own.clone());

        Cancel {
            own: Arc::new(watch::channel(false).0),
            ancestors,
        }
    }

    pub fn cancel(&self) {
        self.own.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        std::iter::once(&self.own)
            .chain(&self.ancestors)
            .any(|signal| *signal.borrow())
    }

    pub async fn unless_cancelled<T>(&self, future: impl Future<Output = T>) -> Option<T> {
        tokio::select! {
            biased;
            () = self.cancelled() => None,
            value = future => Some(value),
        }
    }

    /// Completes once cancelled, and never for a signal nobody cancels.
    pub async fn cancelled(&self) {
        let waits = std::iter::once(&self.own)
            .chain(&self.ancestors)
            .map(|signal| {
                let mut receiver = signal.subscribe();

                Box::pin(async move {
                    let _ = receiver.wait_for(|cancelled| *cancelled).await;
                })
            });

        futures_util::future::select_all(waits).await;
    }
}
