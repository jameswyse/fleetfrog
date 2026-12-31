#![cfg_attr(windows, windows_subsystem = "windows")]
#![cfg_attr(
    windows,
    allow(
        dead_code,
        reason = "the agent uses the rest of the modules it shares with the tray"
    )
)]
#![cfg_attr(windows, deny(clippy::disallowed_methods))]

cfg_select! {
    windows => {
        mod drawing;
        mod face;
        #[path = "../frog.rs"]
        mod frog;
        mod icon;
        #[path = "../windows_service/places.rs"]
        mod places;
        #[path = "../windows_service/status.rs"]
        mod status;
        mod tray;
        #[path = "../windows_clock.rs"]
        mod windows_clock;
        #[path = "../windows_text.rs"]
        mod windows_text;

        use places::Places;

        fn main() {
            tray::run();
        }
    }
    _ => {
        fn main() {}
    }
}
