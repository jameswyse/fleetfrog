use std::time::Duration;

use crate::frog::LONG_WITHOUT_HUB;
use crate::status::ServiceStatus;

#[derive(Default)]
pub struct Face {
    has_connected: bool,
    disconnected_at: Option<Duration>,
}

impl Face {
    pub fn for_status(&mut self, status: ServiceStatus, now: Duration) -> ServiceStatus {
        if status != ServiceStatus::Disconnected {
            self.has_connected |= status == ServiceStatus::Connected;
            self.disconnected_at = None;
            return status;
        }

        let disconnected_at = *self.disconnected_at.get_or_insert(now);

        if self.has_connected && now.saturating_sub(disconnected_at) < LONG_WITHOUT_HUB {
            ServiceStatus::Connected
        } else {
            status
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ServiceStatus::{Connected, Disconnected, Stopped};

    const START: Duration = Duration::from_secs(1_000);
    const SECOND: Duration = Duration::from_secs(1);

    #[test]
    fn a_lost_connection_shows_after_three_minutes() {
        let mut face = Face::default();
        let lost = START + SECOND;

        assert_eq!(face.for_status(Connected, START), Connected);
        assert_eq!(face.for_status(Disconnected, lost), Connected);

        let nearly = lost + LONG_WITHOUT_HUB - SECOND;

        assert_eq!(face.for_status(Disconnected, nearly), Connected);
        assert_eq!(
            face.for_status(Disconnected, lost + LONG_WITHOUT_HUB),
            Disconnected
        );
    }

    #[test]
    fn each_lost_connection_gets_its_own_three_minutes() {
        let mut face = Face::default();

        face.for_status(Connected, START);
        face.for_status(Disconnected, START);

        let back = START + LONG_WITHOUT_HUB;

        assert_eq!(face.for_status(Connected, back), Connected);
        assert_eq!(face.for_status(Disconnected, back + SECOND), Connected);
    }

    #[test]
    fn an_agent_that_never_connected_shows_at_once() {
        assert_eq!(
            Face::default().for_status(Disconnected, START),
            Disconnected
        );
    }

    #[test]
    fn a_stopped_agent_shows_at_once() {
        let mut face = Face::default();

        face.for_status(Connected, START);

        assert_eq!(face.for_status(Stopped, START), Stopped);
    }
}
