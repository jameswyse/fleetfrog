use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::io::{AsyncWriteExt, BufReader, Lines};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::time::Instant;

use super::MenuBar;
use super::agent_socket::{self, AgentSocket};
use super::application::prepare;
use super::launch::{Connection, open};
use super::messages::Event;
use super::state::Menu;
use crate::cancel::Cancel;
use crate::cpu_usage::read_ticks;
use crate::installed_app;
use crate::log;
use crate::memory_usage::{read_memory_used, read_total_memory};
use crate::protocol::Tier;

const SETTINGS_CHECK: Duration = Duration::from_secs(15);
const MEASURE_WHILE_OPEN: Duration = Duration::from_secs(3);
const MEASURE_WHILE_CLOSED: Duration = Duration::from_secs(60);
const FIRST_RESTART_DELAY: Duration = Duration::from_secs(1);
const LONGEST_RESTART_DELAY: Duration = Duration::from_secs(10 * 60);
const HEALTHY: Duration = Duration::from_secs(60);
const BIND_AGAIN_AFTER: Duration = Duration::from_secs(60);
const ROOM_TO_RECONNECT: Duration = Duration::from_secs(2);

pub async fn supervise(menu_bar: MenuBar, installed: Option<PathBuf>, stopping: Cancel) {
    let read_name = async {
        let name = crate::machine::read_pretty_name()
            .await
            .unwrap_or_else(crate::machine::hostname);

        menu_bar.update(|state| state.machine.name = name);
        std::future::pending::<()>().await
    };
    let follow_settings = async {
        loop {
            tokio::time::sleep(SETTINGS_CHECK).await;
            menu_bar.reload_settings();
        }
    };
    let keep_shown = async {
        match running_app(installed.as_deref()) {
            Some(app) => keep_app_open(&menu_bar, &app, &stopping).await,
            None => keep_showing(&menu_bar, installed.as_deref(), &stopping).await,
        }
    };

    tokio::select! {
        () = read_name => {}
        () = follow_settings => {}
        () = keep_shown => {}
    }
}

async fn keep_showing(menu_bar: &MenuBar, installed: Option<&Path>, stopping: &Cancel) {
    let mut state = menu_bar.subscribe();
    let mut delay = FIRST_RESTART_DELAY;

    loop {
        let visible = state.wait_for(|state| state.settings.runs());

        if !matches!(stopping.unless_cancelled(visible).await, Some(Ok(_))) {
            return;
        }

        let Some(application) = stopping.unless_cancelled(application(installed)).await else {
            return;
        };
        let started = Instant::now();
        let shown = match application {
            Ok(application) => launch_and_show(menu_bar, &application, stopping).await,
            Err(error) => Err(error),
        };

        menu_bar.open_menu(None);

        if shown.is_ok() || started.elapsed() >= HEALTHY {
            delay = FIRST_RESTART_DELAY;
        }

        if let Err(error) = shown {
            log::warning("The menu bar item stopped", error);
        }

        if stopping
            .unless_cancelled(tokio::time::sleep(delay))
            .await
            .is_none()
        {
            return;
        }

        delay = (delay * 4).min(LONGEST_RESTART_DELAY);
    }
}

async fn launch_and_show(
    menu_bar: &MenuBar,
    application: &Path,
    stopping: &Cancel,
) -> Result<(), String> {
    match open(application, stopping).await? {
        Some(connection) => show(menu_bar, connection, true, stopping).await,
        None => Ok(()),
    }
}

async fn keep_app_open(menu_bar: &MenuBar, app: &Path, stopping: &Cancel) {
    let socket = loop {
        match AgentSocket::bind(&agent_socket::path(), app).await {
            Ok(socket) => break socket,
            Err(error) => log::warning("The menu bar item can't start yet", error),
        }

        if stopping
            .unless_cancelled(tokio::time::sleep(BIND_AGAIN_AFTER))
            .await
            .is_none()
        {
            return;
        }
    };
    let mut wait = ROOM_TO_RECONNECT;

    while let Some(connected) = stopping
        .unless_cancelled(socket.connect(menu_bar, wait))
        .await
    {
        let started = Instant::now();
        let shown = match connected {
            Ok(connection) => tokio::select! {
                shown = show(menu_bar, connection, false, stopping) => shown,
                never = socket.turn_others_away() => match never {},
            },
            Err(error) => Err(error),
        };

        menu_bar.show_links(false);
        menu_bar.open_menu(None);
        wait = if shown.is_ok() || started.elapsed() >= HEALTHY {
            ROOM_TO_RECONNECT
        } else {
            (wait * 4).min(LONGEST_RESTART_DELAY)
        };

        if let Err(error) = shown {
            log::warning("The menu bar item stopped", error);
        }
    }
}

async fn show(
    menu_bar: &MenuBar,
    connection: Connection,
    may_choose_management: bool,
    stopping: &Cancel,
) -> Result<(), String> {
    tokio::select! {
        () = keep_current(menu_bar, connection.input) => {}
        () = follow_events(menu_bar, connection.events, may_choose_management) => {}
        () = measure(menu_bar) => {}
        () = stopping.cancelled() => return Ok(()),
    }

    if menu_bar.runs() {
        return Err("It closed while it should run".into());
    }

    Ok(())
}

fn running_app(installed: Option<&Path>) -> Option<PathBuf> {
    let program = running_program(installed)?;

    installed_app::around(&program).map(Path::to_path_buf)
}

fn running_program(installed: Option<&Path>) -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .filter(|path| path.exists())
        .or_else(|| installed.map(Path::to_path_buf))
}

async fn application(installed: Option<&Path>) -> Result<PathBuf, String> {
    prepare(&running_program(installed).ok_or("The agent's own program is missing")?).await
}

async fn keep_current(menu_bar: &MenuBar, mut input: OwnedWriteHalf) {
    let mut state = menu_bar.subscribe();
    let mut sent = None;

    loop {
        let (snapshot, until_unreachable_for_long) = {
            let state = state.borrow_and_update();

            (state.snapshot(), state.until_unreachable_for_long())
        };

        if sent.as_ref() != Some(&snapshot) {
            let Ok(mut line) = serde_json::to_string(&snapshot) else {
                return;
            };

            line.push('\n');

            if input.write_all(line.as_bytes()).await.is_err() {
                return;
            }

            sent = Some(snapshot);
        }

        let unreachable_for_long = async {
            match until_unreachable_for_long {
                Some(left) => tokio::time::sleep(left).await,
                None => std::future::pending().await,
            }
        };

        tokio::select! {
            changed = state.changed() => {
                if changed.is_err() {
                    return;
                }
            }
            () = unreachable_for_long => {}
        }
    }
}

async fn follow_events(
    menu_bar: &MenuBar,
    mut events: Lines<BufReader<OwnedReadHalf>>,
    may_choose_management: bool,
) {
    while let Ok(Some(line)) = events.next_line().await {
        match serde_json::from_str(&line) {
            Ok(Event::Started(_)) => {}
            Ok(Event::Opened) => menu_bar.open_menu(Some(Menu::Frog)),
            Ok(Event::OpenedLimits) => menu_bar.open_menu(Some(Menu::Limits)),
            Ok(Event::Closed) => menu_bar.open_menu(None),
            Ok(Event::Refresh) => menu_bar.refresh_limits(),
            Ok(Event::ReloadSettings) => menu_bar.reload_changed_settings(),
            Ok(Event::ChoseManagement(on)) => {
                if may_choose_management {
                    choose_management(on);
                }
            }
            Ok(Event::ChoseVisible(visible)) => menu_bar.set_visible(visible),
            Ok(Event::ChoseIcon(icon)) => menu_bar.set_icon(icon),
            Ok(Event::ChoseNotifications(topic, on)) => menu_bar.set_notifications(topic, on),
            Ok(Event::ChoseLimit { tool, shown }) => menu_bar.show_limit(tool, shown),
            Ok(Event::Notified(topic, ids)) => menu_bar.record_notified(topic, ids),
            Ok(Event::OpenedAlerts(alerts)) => menu_bar.see(alerts),
            Ok(Event::ShowedLinks(shows)) => menu_bar.show_links(shows),
            Err(error) => log::warning("Could not read what the menu bar sent", error),
        }
    }
}

fn choose_management(on: bool) {
    let tiers = [Tier::Management];
    let (allow, deny): (&[_], &[_]) = if on { (&tiers, &[]) } else { (&[], &tiers) };

    if let Err(error) = crate::policy::change_policy(allow, deny) {
        log::warning_only(&error.message);
    }
}

async fn measure(menu_bar: &MenuBar) {
    let mut state = menu_bar.subscribe();
    let mut ticks = read_ticks();

    loop {
        let open = state.borrow_and_update().open_menu == Some(Menu::Frog);
        let now = read_ticks();
        let cpu = ticks
            .zip(now)
            .and_then(|(before, now)| now.busy_share_since(before));
        let memory = read_memory_used()
            .zip(read_total_memory())
            .map(|(used, total)| used as f64 / total as f64);
        let disk = crate::disks::read_mac_home().await.first().map(|disk| {
            let free = disk.free_bytes.saturating_add(disk.purgeable_bytes);

            disk.total_bytes.saturating_sub(free) as f64 / disk.total_bytes as f64
        });

        ticks = now;
        menu_bar.update(|state| {
            state.machine.cpu = cpu.or(state.machine.cpu);
            state.machine.memory = memory;
            state.machine.disk = disk;
        });

        let interval = if open || cpu.is_none() {
            MEASURE_WHILE_OPEN
        } else {
            MEASURE_WHILE_CLOSED
        };
        let opened = state.wait_for(|state| state.open_menu == Some(Menu::Frog) && !open);
        let _ = tokio::time::timeout(interval, opened).await;
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt};
    use tokio::net::UnixStream;

    use super::*;

    fn connected() -> (Connection, UnixStream) {
        let (agent, menu) = UnixStream::pair().unwrap();

        (agent.into(), menu)
    }

    #[tokio::test]
    async fn the_menu_gets_the_state_and_leaves_with_the_agent() {
        let menu_bar = MenuBar::default();
        let stopping = Cancel::new();
        let (connection, menu) = connected();
        let mut state = menu_bar.subscribe();
        let opened = async {
            let (input, mut output) = menu.into_split();
            let mut snapshots = BufReader::new(input).lines();

            menu_bar.heard_from_hub();

            while let Some(line) = snapshots.next_line().await.unwrap() {
                if line.contains(r#""hub":"Connected""#) {
                    break;
                }
            }

            output.write_all(b"\"Opened\"\n").await.unwrap();
            state
                .wait_for(|state| state.open_menu.is_some())
                .await
                .unwrap();
            stopping.cancel();
            while snapshots.next_line().await.unwrap().is_some() {}
        };
        let (shown, ()) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(show(&menu_bar, connection, true, &stopping), opened)
        })
        .await
        .unwrap();

        assert_eq!(shown, Ok(()));
    }

    #[tokio::test]
    async fn a_crash_is_told_apart_from_a_menu_that_was_hidden() {
        for (visible, shown) in [
            (false, Ok(())),
            (true, Err("It closed while it should run".to_string())),
        ] {
            let menu_bar = MenuBar::default();
            let (connection, mut menu) = connected();
            let stopping = Cancel::new();

            menu_bar.update(|state| state.settings.visible = visible);

            let closes = async {
                menu.read_u8().await.unwrap();
                drop(menu);
            };
            let (ended, ()) = tokio::join!(show(&menu_bar, connection, true, &stopping), closes);

            assert_eq!(ended, shown);
        }
    }
}
