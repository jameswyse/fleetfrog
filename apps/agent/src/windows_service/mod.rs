mod approval;
mod host;
mod log_file;
mod places;
mod programs;
mod serve;
pub mod services;
mod setup;
mod status;
mod tray;

pub use approval::is_approved;
pub use host::RunningService;
pub use log_file::{log_to, write_log};
pub use places::Places;
pub use programs::{
    is_locked, once_unlocked, replaced_programs, save_tray, unless_missing, write_through,
};
pub use serve::{record_connection, run, serving};
pub use setup::{SetupStopped, Step, finish_install, finish_uninstall};
pub use status::{
    CONNECTED, CONNECTED_STEADILY, DISCONNECTED, NAME, ServiceStatus, is_connected_steadily,
    is_recorded_disconnected, read_status,
};
pub use tray::show_tray;

pub const FINISH_INSTALL: &str = "finish-install";
pub const FINISH_UNINSTALL: &str = "finish-uninstall";
pub const SAVE_TRAY: &str = "save-tray";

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
