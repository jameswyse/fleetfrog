use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::time::Instant;

use super::MenuBar;
use super::application;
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
const LONGEST_EXIT: Duration = Duration::from_secs(1);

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
        let shown = match program(installed).await {
            Ok(program) => show(menu_bar, program, stopping).await,
            Err(error) => Err(error),
        };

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

async fn show(menu_bar: &MenuBar, mut program: Command, stopping: &Cancel) -> Result<(), String> {
    let mut process = program
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| error.to_string())?;
    let (Some(input), Some(output)) = (process.stdin.take(), process.stdout.take()) else {
        return Err("Its input and output are missing".into());
    };

    let ended = tokio::select! {
        ended = process.wait() => ended,
        () = keep_current(menu_bar, input) => process.wait().await,
        () = follow_events(menu_bar, output) => process.wait().await,
        () = measure(menu_bar) => process.wait().await,
        () = stopping.cancelled() => return leave(process).await,
    };

    match ended {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(status.to_string()),
        Err(error) => Err(error.to_string()),
    }
}

async fn leave(mut process: Child) -> Result<(), String> {
    if tokio::time::timeout(LONGEST_EXIT, process.wait())
        .await
        .is_err()
    {
        let _ = process.kill().await;
    }

    Ok(())
}

async fn program(installed: Option<&Path>) -> Result<Command, String> {
    let current = std::env::current_exe().ok().filter(|path| path.exists());
    let executable = current
        .as_deref()
        .or(installed)
        .ok_or("The agent's own program is missing")?;
    let mut command = match application::prepare(executable).await {
        Ok(application) => Command::new(application),
        Err(error) => {
            log::warning("Could not prepare FleetFrog.app", error);
            Command::new(executable)
        }
    };

    command.arg("menu-bar");
    Ok(command)
}

async fn keep_current(menu_bar: &MenuBar, mut input: ChildStdin) {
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

async fn follow_events(menu_bar: &MenuBar, output: ChildStdout) {
    let mut lines = BufReader::new(output).lines();

    while let Ok(Some(line)) = lines.next_line().await {
        match serde_json::from_str(&line) {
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
    use super::*;

    fn script(source: &str) -> Command {
        let mut command = Command::new("/bin/sh");

        command.args(["-c", source]);
        command
    }

    #[tokio::test]
    async fn the_menu_gets_the_state_and_leaves_with_the_agent() {
        let menu_bar = MenuBar::default();
        let stopping = Cancel::new();
        let opens_once_connected = script(
            r#"while read -r line; do case "$line" in *'"hub":"Connected"'*) echo '"Opened"';; esac; done"#,
        );
        let mut state = menu_bar.subscribe();
        let opened = async {
            menu_bar.heard_from_hub();
            state.wait_for(|state| state.menu_open).await.unwrap();
            stopping.cancel();
        };
        let (shown, ()) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(show(&menu_bar, opens_once_connected, &stopping), opened)
        })
        .await
        .unwrap();

        assert_eq!(shown, Ok(()));
    }

    #[tokio::test]
    async fn a_crash_is_told_apart_from_a_menu_that_was_hidden() {
        let menu_bar = MenuBar::default();
        let stopping = Cancel::new();

        assert_eq!(show(&menu_bar, script("exit 0"), &stopping).await, Ok(()));
        assert_eq!(
            show(&menu_bar, script("exit 3"), &stopping).await,
            Err("exit status: 3".into())
        );
    }
}
