use std::io::Read;

use windows_service::Error;
use windows_service::service::{ServiceAccess, ServiceState};
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_sys::Win32::Foundation::ERROR_SERVICE_DOES_NOT_EXIST;

use super::Places;

pub const NAME: &str = "FleetFrogAgent";
pub const CONNECTED: &str = "connected";
pub const CONNECTED_STEADILY: &str = "connected steadily";
pub const DISCONNECTED: &str = "disconnected";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceStatus {
    NotInstalled,
    Stopped,
    Disconnected,
    Connected,
}

pub fn is_missing(error: &Error) -> bool {
    matches!(error, Error::Winapi(error) if error.raw_os_error() == Some(ERROR_SERVICE_DOES_NOT_EXIST as i32))
}

fn says_connected(mut file: impl Read) -> bool {
    let mut text = [0u8; CONNECTED.len()];

    file.read_exact(&mut text).is_ok() && text == *CONNECTED.as_bytes()
}

fn is_recorded(places: &Places, connection: &str) -> bool {
    std::fs::read(places.connection()).is_ok_and(|text| text == connection.as_bytes())
}

pub fn is_connected_steadily(places: &Places) -> bool {
    is_recorded(places, CONNECTED_STEADILY)
}

pub fn is_recorded_disconnected(places: &Places) -> bool {
    is_recorded(places, DISCONNECTED)
}

pub fn read_status(places: &Places) -> Result<ServiceStatus, Error> {
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)?;
    let state = match manager.open_service(NAME, ServiceAccess::QUERY_STATUS) {
        Ok(service) => service.query_status()?.current_state,
        Err(error) if is_missing(&error) => return Ok(ServiceStatus::NotInstalled),
        Err(error) => return Err(error),
    };

    Ok(match state {
        ServiceState::Running
            if std::fs::File::open(places.connection()).is_ok_and(says_connected) =>
        {
            ServiceStatus::Connected
        }
        ServiceState::Running | ServiceState::StartPending => ServiceStatus::Disconnected,
        _ => ServiceStatus::Stopped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_whole_word_means_connected() {
        assert!(says_connected(CONNECTED.as_bytes()));
        assert!(says_connected(CONNECTED_STEADILY.as_bytes()));
        assert!(!says_connected(DISCONNECTED.as_bytes()));
        assert!(!says_connected("connect".as_bytes()));
        assert!(!says_connected("".as_bytes()));
    }
}
