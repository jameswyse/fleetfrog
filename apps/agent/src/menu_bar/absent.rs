use std::path::PathBuf;
use std::sync::Arc;

use crate::hub::rpc::HubClient;
use crate::protocol::ActionRequest;

#[derive(Clone, Default)]
pub struct MenuBar;

pub struct ShownWork;

pub async fn uninstall() -> std::io::Result<()> {
    Ok(())
}

impl MenuBar {
    pub fn start(_: &str, _: Option<PathBuf>) -> Self {
        Self
    }

    pub async fn stop(&self) {}

    pub fn visible(&self) -> Option<bool> {
        None
    }

    pub fn set_visible(&self, _: bool) {}

    pub async fn visibility_changed(&self) {
        std::future::pending().await
    }

    pub fn heard_from_hub(&self) {}

    pub fn lost_hub(&self) {}

    pub async fn read_from_hub(self, _: Arc<HubClient>) {}

    pub fn forget_readings(&self) {}

    pub fn show_action(&self, _: &ActionRequest) -> ShownWork {
        ShownWork
    }

    pub fn show_update(&self, _: &str) -> ShownWork {
        ShownWork
    }

    pub fn show_measuring(&self) -> ShownWork {
        ShownWork
    }
}
