use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::io::{AsyncWriteExt, BufReader, Lines};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::time::Instant;

use super::MenuBar;
use super::application;
use super::launch::{Connection, launch_outside_agent_limits};
use super::messages::Event;
use crate::cpu_usage::read_ticks;
use crate::log;
use crate::memory_usage::{read_memory_used, read_total_memory};
use crate::process::Cancel;

const SETTINGS_CHECK: Duration = Duration::from_secs(15);
const MEASURE_WHILE_OPEN: Duration = Duration::from_secs(3);
const MEASURE_WHILE_CLOSED: Duration = Duration::from_secs(60);
const FIRST_RESTART_DELAY: Duration = Duration::from_secs(1);
const LONGEST_RESTART_DELAY: Duration = Duration::from_secs(10 * 60);
const HEALTHY: Duration = Duration::from_secs(60);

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

    tokio::select! {
        () = read_name => {}
        () = follow_settings => {}
        () = keep_showing(&menu_bar, installed.as_deref(), &stopping) => {}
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

        let started = Instant::now();
        let shown = launch_and_show(menu_bar, installed, stopping).await;

        menu_bar.open_menu(false);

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
    installed: Option<&Path>,
    stopping: &Cancel,
) -> Result<(), String> {
    match launch_outside_agent_limits(&program(installed).await?, stopping).await? {
        Some(connection) => show(menu_bar, connection, stopping).await,
        None => Ok(()),
    }
}

async fn show(menu_bar: &MenuBar, connection: Connection, stopping: &Cancel) -> Result<(), String> {
    tokio::select! {
        () = keep_current(menu_bar, connection.input) => {}
        () = follow_events(menu_bar, connection.events) => {}
        () = measure(menu_bar) => {}
        () = stopping.cancelled() => return Ok(()),
    }

    if menu_bar.runs() {
        return Err("It closed while it should run".into());
    }

    Ok(())
}

async fn program(installed: Option<&Path>) -> Result<Vec<String>, String> {
    let current = std::env::current_exe().ok().filter(|path| path.exists());
    let executable = current
        .as_deref()
        .or(installed)
        .ok_or("The agent's own program is missing")?;
    let program = match application::prepare(executable).await {
        Ok(application) => application,
        Err(error) => {
            log::warning("Could not prepare FleetFrog.app", error);
            executable.into()
        }
    };

    Ok(vec![
        program.to_string_lossy().into_owned(),
        "menu-bar".into(),
    ])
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

async fn follow_events(menu_bar: &MenuBar, mut events: Lines<BufReader<OwnedReadHalf>>) {
    while let Ok(Some(line)) = events.next_line().await {
        match serde_json::from_str(&line) {
            Ok(Event::Started) => {}
            Ok(Event::Opened) => menu_bar.open_menu(true),
            Ok(Event::Closed) => menu_bar.open_menu(false),
            Ok(Event::ChoseVisible(visible)) => menu_bar.set_visible(visible),
            Ok(Event::ChoseIcon(icon)) => menu_bar.set_icon(icon),
            Ok(Event::ChoseNotifications(on)) => menu_bar.set_notifications(on),
            Ok(Event::Notified(alerts)) => menu_bar.record_notified(alerts),
            Ok(Event::OpenedAlerts(alerts)) => menu_bar.see(alerts),
            Err(error) => log::warning("Could not read what the menu bar sent", error),
        }
    }
}

async fn measure(menu_bar: &MenuBar) {
    let mut state = menu_bar.subscribe();
    let mut ticks = read_ticks();

    loop {
        let open = state.borrow_and_update().menu_open;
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
        let opened = state.wait_for(|state| state.menu_open && !open);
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
            state.wait_for(|state| state.menu_open).await.unwrap();
            stopping.cancel();
            while snapshots.next_line().await.unwrap().is_some() {}
        };
        let (shown, ()) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(show(&menu_bar, connection, &stopping), opened)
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
            let (ended, ()) = tokio::join!(show(&menu_bar, connection, &stopping), closes);

            assert_eq!(ended, shown);
        }
    }
}
