mod approval;
mod places;
mod serve;
mod setup;
mod status;
mod tray;

pub use approval::is_approved;
pub use places::{Places, TRAY};
pub use serve::{record_connected, run, serving, write_log};
pub use setup::{SetupStopped, Step, finish_install, finish_uninstall};
pub use status::{NAME, ServiceStatus, read_status};
pub use tray::{show_tray, tray_beside_this_program};

pub const FINISH_INSTALL: &str = "finish-install";
pub const FINISH_UNINSTALL: &str = "finish-uninstall";

pub fn install(settings: &str) -> Result<(), SetupStopped> {
    if is_approved() {
        return finish_install(settings);
    }

    let settings = settings.trim_end_matches(['\\', '/']);

    approval::run_approved(&format!("agent {FINISH_INSTALL} \"{settings}\""))
}

pub fn uninstall() -> Result<(), SetupStopped> {
    if is_approved() {
        return finish_uninstall();
    }

    approval::run_approved(&format!("agent {FINISH_UNINSTALL}"))
}
