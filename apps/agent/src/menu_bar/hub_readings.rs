use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use url::{Host, Url};

use super::MenuBar;
use super::state::State;
use crate::hub::rpc::HubClient;
use crate::log;
use crate::protocol::{AgentRequest, MenuBarReading};

const WHILE_OPEN: Duration = Duration::from_secs(3);
const WHILE_NOTIFYING: Duration = Duration::from_secs(60);
const WHILE_SHOWING_LIMITS: Duration = Duration::from_secs(2 * 60);
const WHILE_CLOSED: Duration = Duration::from_secs(10 * 60);

impl MenuBar {
    pub async fn read_from_hub(self, client: Arc<HubClient>) {
        let mut state = self.subscribe();
        let mut failing = false;

        loop {
            let Ok(refresh) = state
                .wait_for(State::wants_reading)
                .await
                .map(|state| state.wants_refresh)
            else {
                return;
            };
            let read = client
                .call(AgentRequest::ReadMenuBar { refresh })
                .await
                .map_err(|error| error.to_string())
                .and_then(|reply| {
                    MenuBarReading::deserialize(reply).map_err(|error| error.to_string())
                });

            let limits = read.as_ref().ok().map(|reading| reading.limits.as_slice());

            self.finish_reading(refresh, limits);

            match read {
                Ok(reading) => {
                    failing = false;
                    self.show_reading(reading);
                }
                Err(error) if !failing => {
                    failing = true;
                    log::warning("Could not read plan limits for the menu bar", error);
                }
                Err(_) => {}
            }

            let interval = until_next_reading(&state.borrow());
            let needs_reading =
                state.wait_for(|state| !state.wants_reading() || state.wants_refresh);

            tokio::select! {
                _ = tokio::time::timeout(interval, needs_reading) => {}
                () = self.reading_outdated() => {}
            }
        }
    }

    fn show_reading(&self, reading: MenuBarReading) {
        let learns = |address: &String| {
            let state = self.subscribe();
            let state = state.borrow();

            state.dashboard() != Some(address) && opens_from_here(address, &state.hub_address)
        };

        if let Some(address) = reading.dashboard.filter(learns) {
            self.set_dashboard(address);
        }

        self.show_news(reading.alerts, reading.resets);
        self.show_linked_machines(reading.linked_machines);
    }
}

fn until_next_reading(state: &State) -> Duration {
    if state.open_menu.is_some() || state.shows_links {
        WHILE_OPEN
    } else if state.settings.notifies() {
        WHILE_NOTIFYING
    } else if state.shows_limits() {
        WHILE_SHOWING_LIMITS
    } else {
        WHILE_CLOSED
    }
}

fn is_loopback(address: &Url) -> bool {
    match address.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        Some(Host::Domain(name)) => name == "localhost" || name.ends_with(".localhost"),
        None => false,
    }
}

fn opens_from_here(address: &str, hub_address: &str) -> bool {
    let Ok(address) = Url::parse(address) else {
        return false;
    };

    matches!(address.scheme(), "http" | "https")
        && (!is_loopback(&address) || Url::parse(hub_address).is_ok_and(|hub| is_loopback(&hub)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::menu_bar::state::Menu;

    #[test]
    fn limits_in_the_menu_bar_are_read_more_often_until_it_is_hidden() {
        let mut state = State::default();

        assert_eq!(until_next_reading(&state), WHILE_CLOSED);
        state.settings.show_limit("codex".into(), true);
        assert_eq!(until_next_reading(&state), WHILE_SHOWING_LIMITS);
        state.settings.visible = false;
        assert_eq!(until_next_reading(&state), WHILE_CLOSED);
        state.settings.notifications = true;
        assert_eq!(until_next_reading(&state), WHILE_NOTIFYING);
        state.open_menu = Some(Menu::Limits);
        assert_eq!(until_next_reading(&state), WHILE_OPEN);
        state = State::default();
        state.shows_links = true;
        assert_eq!(until_next_reading(&state), WHILE_OPEN);
    }

    #[test]
    fn a_dashboard_address_must_open_from_this_mac() {
        let remote = "wss://hub.example.test:7421";
        let local = "ws://127.0.0.1:7421";

        assert!(opens_from_here("https://frogs.example.test", remote));
        assert!(opens_from_here("http://192.0.2.7:7420", remote));
        assert!(!opens_from_here("http://localhost:7420", remote));
        assert!(!opens_from_here("http://[::1]:7420", remote));
        assert!(opens_from_here("http://localhost:7420", local));
        assert!(!opens_from_here("file:///Applications", local));
        assert!(!opens_from_here("not an address", local));
    }
}
