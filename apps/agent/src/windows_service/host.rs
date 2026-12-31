use std::sync::{Arc, OnceLock};
use std::time::Duration;

use windows_service::service::{
    ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{
    ServiceControlHandlerResult, ServiceStatusHandle, register,
};

use crate::cancel::Cancel;

const LONGEST_STOP: Duration = Duration::from_secs(20);

fn status(state: ServiceState) -> ServiceStatus {
    ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted: if state == ServiceState::Running {
            ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN
        } else {
            ServiceControlAccept::empty()
        },
        exit_code: ServiceExitCode::NO_ERROR,
        checkpoint: 0,
        wait_hint: if state == ServiceState::StopPending {
            LONGEST_STOP
        } else {
            Duration::ZERO
        },
        process_id: None,
    }
}

pub struct RunningService {
    handle: ServiceStatusHandle,
    pub stopping: Cancel,
}

impl RunningService {
    pub fn start(name: &str) -> windows_service::Result<RunningService> {
        let stopping = Cancel::new();
        let shared = Arc::new(OnceLock::<ServiceStatusHandle>::new());
        let handle = register(name, {
            let (stopping, handle) = (stopping.clone(), shared.clone());

            move |control| match control {
                ServiceControl::Stop | ServiceControl::Shutdown => {
                    if let Some(handle) = handle.get() {
                        let _ = handle.set_service_status(status(ServiceState::StopPending));
                    }

                    stopping.cancel();
                    ServiceControlHandlerResult::NoError
                }
                ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
                _ => ServiceControlHandlerResult::NotImplemented,
            }
        })?;
        let _ = shared.set(handle);
        let _ = handle.set_service_status(status(ServiceState::Running));

        Ok(RunningService { handle, stopping })
    }

    pub fn stopped(self) {
        let _ = self
            .handle
            .set_service_status(status(ServiceState::Stopped));
    }
}
