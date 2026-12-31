use super::messages::{HubState, Machine, Snapshot};
use crate::client::views::agent_name;
use crate::protocol::{MenuBarAccount, MenuBarReset, MenuBarWindow};
use crate::time::Utc;

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;
const WEEK: u32 = 7 * 24 * 60;
const NEAR_LIMIT: f64 = 90.0;
const MOST_LETTERS: usize = 100;
const NO_READING: &str = "No reading yet";
const CANNOT_REACH_THE_HUB: &str = "Can't reach the hub";
const AGENT_NOT_RUNNING: &str = "Agent not running";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Plain,
    Ahead,
    Danger,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    pub left: Option<f64>,
    pub percentage: String,
    pub time_left: Option<f64>,
    pub reset: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LimitRow {
    pub tool: String,
    pub is_provider: bool,
    pub name: String,
    pub reading: Option<Reading>,
    pub tone: Tone,
    pub muted: bool,
    pub pace: String,
    pub resets: String,
    pub tooltip: String,
    spoken: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FigureStyle {
    Plain,
    Near,
    Reached,
    Old,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Figure {
    pub text: String,
    pub style: FigureStyle,
    pub tooltip: String,
    pub spoken: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Row {
    Status {
        detail: String,
        unreachable: bool,
    },
    Machine(Machine),
    LimitHeadings,
    Limit(LimitRow),
    Account {
        tool: String,
        name: String,
        detail: String,
    },
    LimitDetail(LimitRow),
}

impl Row {
    pub fn starts_group(&self) -> bool {
        !matches!(self, Row::Limit(_) | Row::LimitDetail(_))
    }

    pub fn spoken(&self) -> String {
        match self {
            Row::Status { detail, .. } => format!("FleetFrog. {detail}"),
            Row::Machine(machine) => std::iter::once(machine.name.clone())
                .chain(
                    readings(machine)
                        .into_iter()
                        .filter(|(_, share)| share.is_some())
                        .map(|(name, share)| format!("{name} {}", describe_share(share))),
                )
                .collect::<Vec<_>>()
                .join(". "),
            Row::LimitHeadings => "Plan limits".into(),
            Row::Limit(limit) | Row::LimitDetail(limit) => limit.spoken.clone(),
            Row::Account { name, detail, .. } => format!("{name}. {detail}"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Freshness {
    pub updated: String,
    pub refreshing: bool,
    pub can_refresh: bool,
}

pub fn readings(machine: &Machine) -> [(&'static str, Option<f64>); 3] {
    [
        ("CPU", machine.cpu),
        ("Memory", machine.memory),
        ("Disk", machine.disk),
    ]
}

pub fn describe_share(share: Option<f64>) -> String {
    share.map_or("–".into(), |share| format!("{:.0}%", share * 100.0))
}

fn counted(count: i64, unit: &str) -> String {
    format!("{count} {unit}{}", if count == 1 { "" } else { "s" })
}

fn describe_ago(at: Utc, now: Utc) -> String {
    let passed = now.millis() - at.millis();

    if passed >= DAY {
        format!("{} ago", counted(passed / DAY, "day"))
    } else if passed >= HOUR {
        format!("{} ago", counted(passed / HOUR, "hour"))
    } else if passed >= MINUTE {
        format!("{} min ago", passed / MINUTE)
    } else {
        "just now".into()
    }
}

pub fn shorten(text: &str, widest: f64, measure: impl Fn(&str) -> f64) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");

    if line.chars().count() <= MOST_LETTERS && measure(&line) <= widest {
        return line;
    }

    let letters: Vec<char> = line.chars().take(MOST_LETTERS).collect();

    (0..letters.len())
        .rev()
        .map(|count| {
            let start: String = letters[..count].iter().collect();

            format!("{}…", start.trim_end())
        })
        .find(|short| measure(short) <= widest)
        .unwrap_or_else(|| "…".into())
}

pub fn icon(snapshot: &Snapshot, now: Utc) -> String {
    let status = status(snapshot, now);

    match snapshot.alerts.as_ref().map_or(0, Vec::len) {
        0 => status,
        count => format!("{status}, {}", counted(count as i64, "alert")),
    }
}

pub fn status(snapshot: &Snapshot, now: Utc) -> String {
    match (&snapshot.hub, &snapshot.activity) {
        (HubState::NotRunning, _) => AGENT_NOT_RUNNING.into(),
        (HubState::Unreachable { last_heard, .. }, _) => match last_heard {
            Some(at) => format!("Can't reach the hub. Last heard {}", describe_ago(*at, now)),
            None => CANNOT_REACH_THE_HUB.into(),
        },
        (_, Some(activity)) => activity.clone(),
        (HubState::Connecting, None) => "Connecting to the hub".into(),
        (HubState::Connected, None) => "Connected".into(),
    }
}

pub fn rows(snapshot: &Snapshot, now: Utc, describe_locally: impl Fn(Utc) -> String) -> Vec<Row> {
    let mut rows = vec![
        Row::Status {
            detail: status(snapshot, now),
            unreachable: snapshot.is_unreachable(),
        },
        Row::Machine(snapshot.machine.clone()),
    ];

    if !snapshot.limits.is_empty() {
        rows.push(Row::LimitHeadings);
        rows.extend(
            snapshot
                .limits
                .iter()
                .flat_map(|account| account_rows(account, snapshot, now, &describe_locally))
                .map(Row::Limit),
        );
    }

    rows
}

pub fn limits_rows(
    snapshot: &Snapshot,
    tool: &str,
    now: Utc,
    describe_locally: impl Fn(Utc) -> String,
) -> Vec<Row> {
    let mut accounts = accounts_of(snapshot, tool).peekable();

    if accounts.peek().is_none() {
        return vec![Row::Account {
            tool: tool.into(),
            name: agent_name(tool).into(),
            detail: why_no_reading(snapshot).into(),
        }];
    }

    accounts
        .flat_map(|account| {
            let header = Row::Account {
                tool: tool.into(),
                name: account_name(account, &snapshot.limits),
                detail: account.plan.clone().unwrap_or("Plan unknown".into()),
            };
            let main = main_window(&account.windows);
            let limits = main.into_iter().chain(other_windows(account, main));
            let limits: Vec<_> = limits
                .map(|window| {
                    let name = Some(limit_name(window));
                    let limit = limit_row(
                        account,
                        snapshot,
                        now,
                        &describe_locally,
                        name,
                        Some(window),
                    );

                    Row::LimitDetail(LimitRow {
                        spoken: speak_detail(account_name(account, &snapshot.limits), &limit),
                        ..limit
                    })
                })
                .collect();

            std::iter::once(header).chain(limits)
        })
        .collect()
}

pub fn figure(
    snapshot: &Snapshot,
    tool: &str,
    now: Utc,
    describe_locally: impl Fn(Utc) -> String,
) -> Figure {
    let left = |limit: &LimitRow| limit.reading.as_ref().and_then(|reading| reading.left);
    let limits_from = |choose: fn(&[MenuBarWindow]) -> Option<&MenuBarWindow>| -> Vec<_> {
        accounts_of(snapshot, tool)
            .filter_map(|account| {
                let window = Some(choose(&account.windows)?);

                Some(limit_row(
                    account,
                    snapshot,
                    now,
                    &describe_locally,
                    None,
                    window,
                ))
            })
            .collect()
    };
    let mut limits = limits_from(shared_week);

    if limits.is_empty() {
        limits = limits_from(|windows| main_window(windows).or(first_longest(windows)));
    }

    let lowest = limits.into_iter().min_by(|one, other| {
        let left = |limit| left(limit).unwrap_or(f64::INFINITY);

        left(one)
            .total_cmp(&left(other))
            .then(one.muted.cmp(&other.muted))
    });
    let Some(limit) = lowest else {
        let text = format!(
            "{}, {}",
            agent_name(tool),
            why_no_reading(snapshot).to_lowercase()
        );

        return Figure {
            text: "–".into(),
            style: FigureStyle::Plain,
            tooltip: text.clone(),
            spoken: text,
        };
    };

    let unreachable = why_unreachable(snapshot).map(String::from);

    Figure {
        style: match (left(&limit), limit.tone) {
            (None, _) => FigureStyle::Plain,
            _ if limit.muted => FigureStyle::Old,
            (Some(0.0), _) => FigureStyle::Reached,
            (_, Tone::Danger) => FigureStyle::Near,
            _ => FigureStyle::Plain,
        },
        text: limit
            .reading
            .map_or("–".into(), |reading| reading.percentage),
        tooltip: join("\n", [Some(limit.tooltip), unreachable.clone()]),
        spoken: join(", ", [Some(limit.spoken), unreachable]),
    }
}

fn why_no_reading(snapshot: &Snapshot) -> &'static str {
    why_unreachable(snapshot).unwrap_or(NO_READING)
}

fn why_unreachable(snapshot: &Snapshot) -> Option<&'static str> {
    match snapshot.hub {
        HubState::NotRunning => Some(AGENT_NOT_RUNNING),
        HubState::Unreachable { .. } => Some(CANNOT_REACH_THE_HUB),
        HubState::Connecting | HubState::Connected => None,
    }
}

fn speak_detail(provider: String, limit: &LimitRow) -> String {
    let left = limit
        .reading
        .as_ref()
        .filter(|reading| reading.left.is_some())
        .map(|reading| format!("{} left", reading.percentage));

    join(
        ", ",
        [
            Some(provider),
            Some(limit.name.clone()),
            left,
            Some(limit.pace.clone()),
            Some(limit.resets.clone()),
        ],
    )
}

fn accounts_of<'a>(
    snapshot: &'a Snapshot,
    tool: &'a str,
) -> impl Iterator<Item = &'a MenuBarAccount> {
    snapshot
        .limits
        .iter()
        .filter(move |account| account.tool == tool)
}

pub fn freshness(snapshot: &Snapshot, tool: Option<&str>, now: Utc) -> Option<Freshness> {
    let (old, recent): (Vec<_>, Vec<_>) = snapshot
        .limits
        .iter()
        .filter(|account| tool.is_none_or(|tool| account.tool == tool))
        .partition(|account| is_old(account, now));
    let oldest = |accounts: &[&MenuBarAccount]| {
        accounts
            .iter()
            .map(|account| account.read_at)
            .min_by_key(|at| at.millis())
            .map(|at| describe_ago(at, now))
    };
    let updated = match (oldest(&recent), oldest(&old), old.as_slice()) {
        (Some(recent), Some(old), [account]) => {
            format!(
                "Updated {recent}, {} {old}",
                account_name(account, &snapshot.limits)
            )
        }
        (Some(recent), Some(old), _) => format!("Updated {recent}, others {old}"),
        (Some(all), None, _) | (None, Some(all), _) => format!("Updated {all}"),
        (None, None, _) => return None,
    };

    Some(Freshness {
        updated,
        refreshing: snapshot.refreshing,
        can_refresh: matches!(snapshot.hub, HubState::Connected),
    })
}

fn is_old(account: &MenuBarAccount, now: Utc) -> bool {
    let longest = if account.tool == "grok-build" {
        2 * HOUR
    } else {
        20 * MINUTE
    };

    now.millis() - account.read_at.millis() >= longest
}

fn account_name(account: &MenuBarAccount, accounts: &[MenuBarAccount]) -> String {
    let mut same_tool = accounts.iter().filter(|other| other.tool == account.tool);
    let position = same_tool.position(|other| std::ptr::eq(other, account));
    let number = match position {
        Some(0) if same_tool.next().is_none() => None,
        Some(index) => Some(index + 1),
        None => None,
    };

    provider_name(&account.tool, number)
}

fn provider_name(tool: &str, number: Option<usize>) -> String {
    let name = agent_name(tool);

    match number {
        Some(number) => format!("{name} {number}"),
        None => name.into(),
    }
}

fn main_window(windows: &[MenuBarWindow]) -> Option<&MenuBarWindow> {
    let shared = windows
        .iter()
        .filter(|window| window.model.is_none())
        .max_by_key(|window| window.minutes);

    shared.or(match windows {
        [only] => Some(only),
        _ => None,
    })
}

fn shared_week(windows: &[MenuBarWindow]) -> Option<&MenuBarWindow> {
    windows
        .iter()
        .find(|window| window.model.is_none() && window.minutes == Some(WEEK))
}

fn is_shared_week(window: &MenuBarWindow) -> bool {
    window.model.is_none() && window.minutes.is_none_or(|minutes| minutes == WEEK)
}

fn limit_name(window: &MenuBarWindow) -> String {
    let length = window
        .minutes
        .filter(|minutes| *minutes != WEEK || window.model.is_none())
        .map(describe_length);

    match (length, &window.model) {
        (Some(length), Some(model)) => format!("{length}, {model}"),
        (Some(length), None) => length,
        (None, Some(model)) => model.clone(),
        (None, None) => "Limit".into(),
    }
}

fn first_longest(windows: &[MenuBarWindow]) -> Option<&MenuBarWindow> {
    windows.iter().rev().max_by_key(|window| window.minutes)
}

fn other_windows<'a>(
    account: &'a MenuBarAccount,
    main: Option<&'a MenuBarWindow>,
) -> impl Iterator<Item = &'a MenuBarWindow> {
    account
        .windows
        .iter()
        .filter(move |window| !main.is_some_and(|main| std::ptr::eq(main, *window)))
}

fn account_rows(
    account: &MenuBarAccount,
    snapshot: &Snapshot,
    now: Utc,
    describe_locally: &impl Fn(Utc) -> String,
) -> Vec<LimitRow> {
    let row = |name, window| limit_row(account, snapshot, now, describe_locally, name, window);
    let main = main_window(&account.windows);

    std::iter::once(row(None, main))
        .chain(
            other_windows(account, main).map(|window| row(Some(limit_name(window)), Some(window))),
        )
        .collect()
}

fn limit_row(
    account: &MenuBarAccount,
    snapshot: &Snapshot,
    now: Utc,
    describe_locally: &impl Fn(Utc) -> String,
    own_name: Option<String>,
    window: Option<&MenuBarWindow>,
) -> LimitRow {
    let provider = account_name(account, &snapshot.limits);
    let plan = account
        .plan
        .clone()
        .filter(|_| provider != agent_name(&account.tool));
    let old = is_old(account, now);
    let muted = old || snapshot.is_unreachable();
    let updated = old.then(|| format!("Updated {}", describe_ago(account.read_at, now)));
    let resets_at = window.and_then(|window| window.resets_at);
    let has_reset = resets_at.is_some_and(|at| at.millis() <= now.millis());
    let current = window.filter(|_| !muted && !has_reset);
    let shortfall = current.and_then(|window| describe_shortfall(window, now));
    let reading = window.map(|window| read(window, has_reset, current, now));
    let left = reading
        .as_ref()
        .filter(|_| !has_reset)
        .map(|reading| format!("{} left", reading.percentage));
    let title = join(
        ", ",
        [
            Some(provider.clone()),
            plan,
            own_name.clone().or_else(|| {
                window
                    .filter(|window| !is_shared_week(window))
                    .map(limit_name)
            }),
        ],
    );
    let waiting = has_reset.then(|| "Waiting for a new reading".to_string());
    let shortfall_note = shortfall.as_ref().map(|(text, _)| text.clone());
    let pace = waiting
        .clone()
        .or(shortfall_note.clone())
        .unwrap_or_else(|| describe_pace(old, muted, current).into());
    let note = join(", ", [waiting, shortfall_note, updated]);
    let note = Some(note).filter(|note| !note.is_empty());
    let resets = resets_at
        .filter(|_| !has_reset)
        .map(|at| format!("Resets {}", describe_locally(at)));

    LimitRow {
        tool: account.tool.clone(),
        is_provider: own_name.is_none(),
        name: own_name.unwrap_or(provider),
        tone: shortfall.map_or(Tone::Plain, |(_, tone)| tone),
        muted: muted || has_reset,
        pace,
        resets: resets.clone().unwrap_or_else(|| {
            if has_reset {
                "Reset due"
            } else {
                "No reset time"
            }
            .into()
        }),
        tooltip: join("\n", [Some(title.clone()), note.clone(), resets.clone()]),
        spoken: join(", ", [Some(title), left, note, resets]),
        reading,
    }
}

fn describe_pace(old: bool, muted: bool, current: Option<&MenuBarWindow>) -> &'static str {
    if old {
        "Old reading"
    } else if muted {
        CANNOT_REACH_THE_HUB
    } else if current.is_some_and(|window| window.pace.is_some()) {
        "Lasts until it resets"
    } else {
        "Pace unknown"
    }
}

fn join<const COUNT: usize>(separator: &str, parts: [Option<String>; COUNT]) -> String {
    parts
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(separator)
}

pub fn reset_title(reset: &MenuBarReset) -> String {
    let one = reset.limits.len() == 1;
    let news = match (reset.kind.as_str(), one) {
        ("early", true) => "limit reset early!",
        ("early", false) => "limits reset early!",
        (_, true) => "limit has reset!",
        (_, false) => "limits have reset!",
    };

    let provider = provider_name(&reset.tool, reset.account_number);

    match reset.account_number {
        Some(_) => format!("{provider}'s {news}"),
        None => format!("{provider} {news}"),
    }
}

pub fn reset_body(reset: &MenuBarReset, describe_day: &impl Fn(Utc) -> String) -> String {
    let which = (!reset.every_limit).then(|| listed(&reset.limits));
    let how = match reset.kind.as_str() {
        "early" if reset.every_limit => Some("A nice surprise".into()),
        "saved" => Some("Used a saved reset".into()),
        _ => None,
    };
    let next = reset
        .next_reset_at
        .map(|at| format!("Next reset {}", describe_day(at)));

    [which, how, next]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(". ")
}

fn listed(names: &[String]) -> String {
    match names {
        [first @ .., last] if !first.is_empty() => format!("{} and {last}", first.join(", ")),
        _ => names.concat(),
    }
}

fn read(
    window: &MenuBarWindow,
    has_reset: bool,
    current: Option<&MenuBarWindow>,
    now: Utc,
) -> Reading {
    let left = (!has_reset).then_some((100.0 - window.used_percent).max(0.0));

    Reading {
        left,
        percentage: match left {
            Some(left) if left > 0.0 && left < 1.0 => "<1%".into(),
            Some(left) => format!("{}%", left.floor()),
            None => "–".into(),
        },
        time_left: current
            .and_then(|window| window.pace.as_ref())
            .map(|pace| 1.0 - pace.passed),
        reset: match window.resets_at {
            Some(_) if has_reset => "Due".into(),
            Some(at) => describe_span(at.millis() - now.millis()),
            None => "–".into(),
        },
    }
}

fn describe_shortfall(window: &MenuBarWindow, now: Utc) -> Option<(String, Tone)> {
    let near = window.used_percent >= NEAR_LIMIT;
    let runs_out = window.pace.as_ref().and_then(|pace| pace.runs_out_at);
    let note = match runs_out.zip(window.resets_at) {
        Some((at, _)) if at.millis() <= now.millis() => "May have run out".into(),
        Some((at, resets_at)) => {
            let early = describe_span(resets_at.millis() - at.millis());

            format!("Runs out {early} early")
        }
        None if window.used_percent >= 100.0 => "Limit reached".into(),
        None if near => "Near limit".into(),
        None => return None,
    };

    Some((note, if near { Tone::Danger } else { Tone::Ahead }))
}

fn describe_span(millis: i64) -> String {
    let nearest = |unit: i64| (millis + unit / 2) / unit;

    if nearest(MINUTE) < 60 {
        format!("{} min", nearest(MINUTE).max(1))
    } else if nearest(HOUR) < 24 {
        counted(nearest(HOUR), "hour")
    } else {
        counted(nearest(DAY), "day")
    }
}

fn describe_length(minutes: u32) -> String {
    if minutes == WEEK {
        return "Week".into();
    }

    let minutes = i64::from(minutes);

    if minutes % (24 * 60) == 0 {
        counted(minutes / (24 * 60), "day")
    } else if minutes % 60 == 0 {
        counted(minutes / 60, "hour")
    } else {
        counted(minutes, "minute")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::menu_bar::messages::Alert;
    use crate::menu_bar::settings::IconStyle;
    use crate::protocol::MenuBarPace;

    fn now() -> Utc {
        Utc::parse("2026-01-02T10:00:00Z").unwrap()
    }

    fn from_now(minutes: i64) -> Utc {
        Utc::from_millis(now().millis() + minutes * MINUTE)
    }

    fn window(used_percent: f64, resets_in: i64) -> MenuBarWindow {
        MenuBarWindow {
            minutes: Some(WEEK),
            model: None,
            used_percent,
            resets_at: Some(from_now(resets_in)),
            pace: None,
        }
    }

    fn for_model(model: &str, minutes: u32) -> MenuBarWindow {
        MenuBarWindow {
            minutes: Some(minutes),
            model: Some(model.into()),
            ..window(30.0, 4 * 1440)
        }
    }

    fn account(tool: &str, age: i64, windows: Vec<MenuBarWindow>) -> MenuBarAccount {
        MenuBarAccount {
            tool: tool.into(),
            plan: None,
            read_at: from_now(-age),
            checking: false,
            windows,
        }
    }

    fn connected(limits: Vec<MenuBarAccount>) -> Snapshot {
        Snapshot {
            limits,
            ..snapshot(HubState::Connected, None)
        }
    }

    fn limits(snapshot: &Snapshot) -> Vec<LimitRow> {
        rows(snapshot, now(), |_| "Tue 6 Jan at 10:20 am".into())
            .into_iter()
            .filter_map(|row| match row {
                Row::Limit(limit) => Some(limit),
                _ => None,
            })
            .collect()
    }

    fn limit(window: MenuBarWindow) -> LimitRow {
        limits(&connected(vec![account("codex", 0, vec![window])])).remove(0)
    }

    fn snapshot(hub: HubState, activity: Option<&str>) -> Snapshot {
        Snapshot {
            visible: true,
            management: false,
            icon: IconStyle::Colour,
            hub,
            activity: activity.map(String::from),
            machine: Machine {
                name: "studio".into(),
                cpu: Some(0.124),
                memory: None,
                disk: Some(0.72),
            },
            limits: Vec::new(),
            alerts: None,
            resets: Vec::new(),
            notifies_about: Default::default(),
            unseen_alert: false,
            dashboard: None,
            hub_name: "hub.example.test".into(),
            agent_process: 1,
            linked_machines: None,
            refreshing: false,
            shown_limits: Vec::new(),
        }
    }

    #[test]
    fn says_what_the_agent_is_doing_unless_the_hub_is_out_of_reach() {
        let unreachable = |last_heard| HubState::Unreachable {
            last_heard,
            for_long: false,
        };

        for (hub, activity, expected) in [
            (HubState::Connected, None, "Connected"),
            (HubState::Connecting, None, "Connecting to the hub"),
            (
                HubState::Connected,
                Some("Fetching 3 repositories"),
                "Fetching 3 repositories",
            ),
            (
                unreachable(Some(from_now(-125))),
                Some("Fetching 3 repositories"),
                "Can't reach the hub. Last heard 2 hours ago",
            ),
            (
                unreachable(Some(from_now(-1))),
                None,
                "Can't reach the hub. Last heard 1 min ago",
            ),
            (unreachable(None), None, "Can't reach the hub"),
        ] {
            assert_eq!(status(&snapshot(hub, activity), now()), expected);
        }
    }

    #[test]
    fn the_icon_says_how_many_alerts_there_are() {
        let alert = Alert {
            id: "pond".into(),
            title: "pond is offline".into(),
            detail: "No contact with its agent".into(),
            address: None,
            notify: false,
        };
        let spoken = |count| {
            let snapshot = Snapshot {
                alerts: Some(vec![alert.clone(); count]),
                ..snapshot(HubState::Connected, None)
            };

            icon(&snapshot, now())
        };

        assert_eq!(spoken(0), "Connected");
        assert_eq!(spoken(1), "Connected, 1 alert");
        assert_eq!(spoken(2), "Connected, 2 alerts");
    }

    #[test]
    fn shortens_text_that_would_widen_the_menu() {
        let shorten = |text: &str| shorten(text, 10.0, |text| text.chars().count() as f64);

        assert_eq!(shorten("ten wide.."), "ten wide..");
        assert_eq!(shorten("on\ntwo  li"), "on two li");
        assert_eq!(shorten("just over ten"), "just over…");
        assert_eq!(shorten(&"é".repeat(5000)), format!("{}…", "é".repeat(9)));
    }

    #[test]
    fn a_reset_names_the_numbered_account_as_it_appears_in_the_menu() {
        let mut reset: MenuBarReset = serde_json::from_value(serde_json::json!({
            "id": "pond",
            "tool": "codex",
            "kind": "scheduled",
            "limits": ["Week"],
            "everyLimit": true,
            "nextResetAt": null
        }))
        .unwrap();

        assert_eq!(reset_title(&reset), "Codex limit has reset!");
        reset.account_number = Some(2);
        assert_eq!(reset_title(&reset), "Codex 2's limit has reset!");
        reset.limits.push("Fable".into());
        assert_eq!(reset_title(&reset), "Codex 2's limits have reset!");
    }

    #[test]
    fn a_reset_notification_says_what_reset_how_and_when_the_next_one_is() {
        let words = |kind: &str, limits: &[&str], every_limit| {
            let reset = MenuBarReset {
                id: "pond".into(),
                tool: "codex".into(),
                account_number: None,
                kind: kind.into(),
                limits: limits.iter().map(|name| (*name).into()).collect(),
                every_limit,
                next_reset_at: Some(from_now(3 * 24 * 60)),
            };

            (
                reset_title(&reset),
                reset_body(&reset, &|_| "Mon 5 Jan".into()),
            )
        };

        for (kind, limits, every_limit, title, body) in [
            (
                "scheduled",
                &["Week"][..],
                true,
                "Codex limit has reset!",
                "Next reset Mon 5 Jan",
            ),
            (
                "early",
                &["Week", "Fable"],
                true,
                "Codex limits reset early!",
                "A nice surprise. Next reset Mon 5 Jan",
            ),
            (
                "early",
                &["Fable"],
                false,
                "Codex limit reset early!",
                "Fable. Next reset Mon 5 Jan",
            ),
            (
                "scheduled",
                &["Week", "Fable", "Heron"],
                false,
                "Codex limits have reset!",
                "Week, Fable and Heron. Next reset Mon 5 Jan",
            ),
            (
                "unknown",
                &["Week", "Fable"],
                true,
                "Codex limits have reset!",
                "Next reset Mon 5 Jan",
            ),
            (
                "saved",
                &["Week"],
                true,
                "Codex limit has reset!",
                "Used a saved reset. Next reset Mon 5 Jan",
            ),
        ] {
            assert_eq!(
                words(kind, limits, every_limit),
                (title.into(), body.into())
            );
        }
    }

    #[test]
    fn a_time_always_reads_as_one_rounded_unit() {
        for (minutes, expected) in [
            (0, "1 min"),
            (1, "1 min"),
            (59, "59 min"),
            (89, "1 hour"),
            (7 * 60 - 20, "7 hours"),
            (23 * 60 + 29, "23 hours"),
            (23 * 60 + 30, "1 day"),
            (4 * 1440 + 600, "4 days"),
        ] {
            assert_eq!(describe_span(minutes * MINUTE), expected);
        }

        assert_eq!(describe_span(60 * MINUTE - 1), "1 hour");
    }

    #[test]
    fn a_limit_stands_out_only_when_it_runs_short() {
        let warning = |used, runs_out: Option<i64>| {
            let row = limit(MenuBarWindow {
                pace: Some(MenuBarPace {
                    passed: 0.4,
                    runs_out_at: runs_out.map(from_now),
                }),
                ..window(used, 600)
            });
            let lines: Vec<_> = row.tooltip.lines().map(String::from).collect();

            (row.tone, lines[1].clone())
        };

        for (used, runs_out, tone, expected) in [
            (30.0, None, Tone::Plain, "Resets Tue 6 Jan at 10:20 am"),
            (60.0, Some(180), Tone::Ahead, "Runs out 7 hours early"),
            (60.0, Some(0), Tone::Ahead, "May have run out"),
            (95.0, Some(555), Tone::Danger, "Runs out 45 min early"),
            (95.0, None, Tone::Danger, "Near limit"),
            (100.0, None, Tone::Danger, "Limit reached"),
        ] {
            assert_eq!(warning(used, runs_out), (tone, expected.into()));
        }
    }

    #[test]
    fn never_rounds_a_little_left_down_to_nothing() {
        let percentage = |used| limit(window(used, 600)).reading.unwrap().percentage;

        assert_eq!(percentage(0.0), "100%");
        assert_eq!(percentage(48.2), "51%");
        assert_eq!(percentage(99.5), "<1%");
        assert_eq!(percentage(120.0), "0%");
    }

    #[test]
    fn a_limit_that_has_reset_waits_for_its_next_reading() {
        let row = limit(MenuBarWindow {
            pace: Some(MenuBarPace {
                passed: 0.4,
                runs_out_at: Some(from_now(5)),
            }),
            ..window(95.0, -1)
        });

        assert_eq!(
            row.reading,
            Some(Reading {
                left: None,
                percentage: "–".into(),
                time_left: None,
                reset: "Due".into(),
            })
        );
        assert_eq!(row.tone, Tone::Plain);
        assert!(row.muted);
        assert_eq!(row.tooltip, "Codex\nWaiting for a new reading");
        assert_eq!(row.spoken, "Codex, Waiting for a new reading");
    }

    #[test]
    fn a_provider_shows_its_longest_shared_limit_first() {
        let five_hours = MenuBarWindow {
            minutes: Some(300),
            ..window(10.0, 60)
        };
        let shown = limits(&connected(vec![
            account(
                "codex",
                0,
                vec![
                    five_hours,
                    window(30.0, 1440),
                    for_model("Spark", 300),
                    for_model("Spark", WEEK),
                ],
            ),
            account("opencode", 0, vec![for_model("Fable", WEEK)]),
            account(
                "antigravity",
                0,
                vec![for_model("Gemini", WEEK), for_model("Claude and GPT", WEEK)],
            ),
        ]));

        assert_eq!(
            shown
                .iter()
                .map(|limit| (limit.is_provider, limit.name.as_str()))
                .collect::<Vec<_>>(),
            [
                (true, "Codex"),
                (false, "5 hours"),
                (false, "5 hours, Spark"),
                (false, "Spark"),
                (true, "OpenCode"),
                (true, "Antigravity"),
                (false, "Gemini"),
                (false, "Claude and GPT"),
            ]
        );
        assert_eq!(shown[0].reading.as_ref().unwrap().percentage, "70%");
        assert_eq!(shown[5].reading, None);
    }

    #[test]
    fn two_accounts_with_one_provider_are_numbered_and_name_their_plans() {
        let on = |plan: &str| MenuBarAccount {
            plan: Some(plan.into()),
            ..account("codex", 0, vec![window(30.0, 1440)])
        };
        let shown = |accounts| {
            limits(&connected(accounts))
                .into_iter()
                .map(|limit| {
                    (
                        limit.name,
                        limit.tooltip.lines().next().unwrap().to_string(),
                    )
                })
                .collect::<Vec<_>>()
        };

        assert_eq!(
            shown(vec![on("Max"), on("Pro")]),
            [
                ("Codex 1".into(), "Codex 1, Max".into()),
                ("Codex 2".into(), "Codex 2, Pro".into())
            ]
        );
        assert_eq!(shown(vec![on("Max")]), [("Codex".into(), "Codex".into())]);
    }

    fn figure_of(snapshot: &Snapshot, tool: &str) -> (String, FigureStyle) {
        let figure = figure(snapshot, tool, now(), |_| "Tue 6 Jan at 10:20 am".into());

        (figure.text, figure.style)
    }

    #[test]
    fn the_menu_bar_shows_the_main_limit_of_the_account_with_least_left() {
        let snapshot = connected(vec![
            account(
                "codex",
                0,
                vec![
                    window(20.0, 6000),
                    for_model("Spark", 5 * 60),
                    MenuBarWindow {
                        minutes: Some(5 * 60),
                        ..window(95.0, 60)
                    },
                ],
            ),
            account("codex", 0, vec![window(40.0, 6000)]),
            account("codex", 0, vec![lasting(5 * 60, 95.0)]),
            account(
                "codex",
                0,
                vec![MenuBarWindow {
                    minutes: None,
                    ..window(95.0, 6000)
                }],
            ),
            account(
                "antigravity",
                0,
                vec![for_model("Gemini", WEEK), window_used("Other", 90.0)],
            ),
        ]);

        assert_eq!(
            figure_of(&snapshot, "codex"),
            ("60%".into(), FigureStyle::Plain)
        );
        assert_eq!(
            figure_of(&snapshot, "antigravity"),
            ("70%".into(), FigureStyle::Plain)
        );
        assert_eq!(
            figure_of(&snapshot, "grok-build"),
            ("–".into(), FigureStyle::Plain)
        );
    }

    fn lasting(minutes: u32, used_percent: f64) -> MenuBarWindow {
        MenuBarWindow {
            minutes: Some(minutes),
            ..window(used_percent, 6000)
        }
    }

    #[test]
    fn the_menu_bar_shows_an_old_reading_while_it_is_the_lowest() {
        let old = account("codex", 60, vec![window(80.0, 6000)]);
        let shown_beside = |used| {
            let recent = account("codex", 0, vec![window(used, 6000)]);

            figure_of(&connected(vec![recent, old.clone()]), "codex")
        };

        assert_eq!(shown_beside(40.0), ("20%".into(), FigureStyle::Old));
        assert_eq!(shown_beside(85.0), ("15%".into(), FigureStyle::Plain));
        assert_eq!(shown_beside(80.0), ("20%".into(), FigureStyle::Plain));
    }

    #[test]
    fn a_figure_from_before_the_hub_went_away_says_so() {
        let snapshot = Snapshot {
            hub: unreachable_since(None),
            ..connected(vec![account("codex", 0, vec![window(40.0, 6000)])])
        };
        let figure = figure(&snapshot, "codex", now(), |_| {
            "Tue 6 Jan at 10:20 am".into()
        });

        assert_eq!(figure.style, FigureStyle::Old);
        assert_eq!(
            figure.tooltip,
            "Codex\nResets Tue 6 Jan at 10:20 am\nCan't reach the hub"
        );
        assert!(figure.spoken.ends_with(", Can't reach the hub"));
    }

    #[test]
    fn the_menu_bar_shows_another_limit_only_without_a_weekly_one() {
        let month = 30 * 24 * 60;
        let shown = |windows| figure_of(&connected(vec![account("codex", 0, windows)]), "codex").0;

        assert_eq!(
            shown(vec![lasting(month, 90.0), lasting(WEEK, 40.0)]),
            "60%"
        );
        assert_eq!(
            shown(vec![lasting(month, 90.0), lasting(5 * 60, 40.0)]),
            "10%"
        );
    }

    fn window_used(model: &str, used_percent: f64) -> MenuBarWindow {
        MenuBarWindow {
            used_percent,
            ..for_model(model, WEEK)
        }
    }

    #[test]
    fn the_menu_bar_marks_a_limit_that_is_low_used_up_or_out_of_date() {
        for (used, age, resets_in, expected) in [
            (0.0, 0, 6000, ("100%", FigureStyle::Plain)),
            (90.0, 0, 6000, ("10%", FigureStyle::Near)),
            (99.4, 0, 6000, ("<1%", FigureStyle::Near)),
            (100.0, 0, 6000, ("0%", FigureStyle::Reached)),
            (95.0, 60, 6000, ("5%", FigureStyle::Old)),
            (95.0, 0, -1, ("–", FigureStyle::Plain)),
        ] {
            let limits = vec![account("codex", age, vec![window(used, resets_in)])];
            let (text, style) = expected;

            assert_eq!(figure_of(&connected(limits), "codex"), (text.into(), style));
        }
    }

    #[test]
    fn a_providers_menu_always_says_how_each_limit_is_going_and_when_it_resets() {
        let details = |snapshot: &Snapshot| {
            limits_rows(snapshot, "codex", now(), |_| "Tue 6 Jan at 10:20 am".into())
                .into_iter()
                .map(|row| match row {
                    Row::Account { name, detail, .. } => format!("{name}: {detail}"),
                    Row::LimitDetail(limit) => {
                        format!("{} | {} | {}", limit.name, limit.pace, limit.resets)
                    }
                    _ => String::new(),
                })
                .collect::<Vec<_>>()
        };
        let pace = |runs_out_at| MenuBarWindow {
            pace: Some(MenuBarPace {
                passed: 0.4,
                runs_out_at,
            }),
            ..window(50.0, 6000)
        };
        let resets = "Resets Tue 6 Jan at 10:20 am";
        let codex = MenuBarAccount {
            plan: Some("Pro".into()),
            ..account(
                "codex",
                0,
                vec![
                    for_model("Spark", WEEK),
                    pace(Some(from_now(6000 - 7 * 60))),
                    MenuBarWindow {
                        minutes: Some(5 * 60),
                        resets_at: None,
                        ..window(10.0, 0)
                    },
                ],
            )
        };
        let snapshot = connected(vec![
            codex,
            account("antigravity", 0, vec![window(1.0, 60)]),
        ]);

        assert_eq!(
            details(&snapshot),
            [
                "Codex: Pro".to_string(),
                format!("Week | Runs out 7 hours early | {resets}"),
                format!("Spark | Pace unknown | {resets}"),
                "5 hours | Pace unknown | No reset time".into(),
            ]
        );
        assert_eq!(
            details(&connected(vec![account(
                "codex",
                0,
                vec![pace(None), window(50.0, -1)]
            )])),
            [
                "Codex: Plan unknown".to_string(),
                "Week | Waiting for a new reading | Reset due".into(),
                format!("Week | Lasts until it resets | {resets}"),
            ]
        );
        assert_eq!(
            details(&connected(vec![account("codex", 60, vec![pace(None)])])),
            [
                "Codex: Plan unknown".to_string(),
                format!("Week | Old reading | {resets}"),
            ]
        );
        assert_eq!(details(&connected(Vec::new())), ["Codex: No reading yet"]);
    }

    #[test]
    fn a_providers_menu_reads_out_what_each_limit_shows() {
        let lasts = MenuBarWindow {
            pace: Some(MenuBarPace {
                passed: 0.4,
                runs_out_at: None,
            }),
            ..window(25.0, 6000)
        };
        let spoken = |hub, window| {
            let snapshot = Snapshot {
                hub,
                ..connected(vec![account("codex", 0, vec![window])])
            };
            let rows = limits_rows(&snapshot, "codex", now(), |_| {
                "Tue 6 Jan at 10:20 am".into()
            });

            rows.last().unwrap().spoken()
        };
        let resets = "Resets Tue 6 Jan at 10:20 am";

        assert_eq!(
            spoken(HubState::Connected, lasts.clone()),
            format!("Codex, Week, 75% left, Lasts until it resets, {resets}")
        );
        assert_eq!(
            spoken(HubState::Connected, window(25.0, 6000)),
            format!("Codex, Week, 75% left, Pace unknown, {resets}")
        );
        assert_eq!(
            spoken(unreachable_since(None), lasts),
            format!("Codex, Week, 75% left, Can't reach the hub, {resets}")
        );
        assert_eq!(
            spoken(HubState::Connected, window(25.0, -1)),
            "Codex, Week, Waiting for a new reading, Reset due"
        );
    }

    #[test]
    fn a_provider_without_a_reading_says_when_the_hub_is_why() {
        let snapshot = Snapshot {
            hub: unreachable_since(None),
            ..connected(Vec::new())
        };
        let figure = figure(&snapshot, "codex", now(), |_| String::new());
        let rows = limits_rows(&snapshot, "codex", now(), |_| String::new());

        assert_eq!(figure.spoken, "Codex, can't reach the hub");
        assert_eq!(rows[0].spoken(), "Codex. Can't reach the hub");
    }

    fn unreachable_since(last_heard: Option<Utc>) -> HubState {
        HubState::Unreachable {
            last_heard,
            for_long: true,
        }
    }

    #[test]
    fn an_old_reading_makes_no_prediction() {
        let muted = |tool, age| {
            let limits = connected(vec![account(tool, age, vec![window(95.0, 600)])]);
            let row = self::limits(&limits).remove(0);

            row.muted && row.tone == Tone::Plain
        };

        assert!(!muted("codex", 19));
        assert!(muted("codex", 20));
        assert!(!muted("grok-build", 119));
        assert!(muted("grok-build", 120));
    }

    #[test]
    fn says_when_limits_were_read_and_names_an_old_one() {
        let updated = |ages: &[(&str, i64)]| {
            let accounts = ages
                .iter()
                .map(|(tool, age)| account(tool, *age, vec![window(30.0, 6000)]))
                .collect();

            freshness(&connected(accounts), None, now()).map(|freshness| freshness.updated)
        };

        for (ages, expected) in [
            (
                vec![("codex", 3), ("antigravity", 12)],
                "Updated 12 min ago",
            ),
            (
                vec![("codex", 0), ("antigravity", 2 * 1440)],
                "Updated just now, Antigravity 2 days ago",
            ),
            (
                vec![("codex", 0), ("antigravity", 2 * 1440), ("opencode", 60)],
                "Updated just now, others 2 days ago",
            ),
            (
                vec![("codex", 60), ("antigravity", 2 * 1440)],
                "Updated 2 days ago",
            ),
        ] {
            assert_eq!(updated(&ages).as_deref(), Some(expected));
        }

        assert_eq!(updated(&[]), None);
    }

    #[test]
    fn only_a_connected_menu_can_refresh() {
        let can_refresh = |hub| {
            let snapshot = Snapshot {
                hub,
                ..connected(vec![account("codex", 0, vec![window(30.0, 1440)])])
            };

            freshness(&snapshot, None, now()).unwrap().can_refresh
        };

        assert!(can_refresh(HubState::Connected));
        assert!(!can_refresh(HubState::Connecting));
        assert!(!can_refresh(HubState::Unreachable {
            last_heard: None,
            for_long: false
        }));
    }

    #[test]
    fn a_limit_says_why_it_has_no_reading() {
        for (hub, expected) in [
            (HubState::NotRunning, "Agent not running"),
            (unreachable_since(None), "Can't reach the hub"),
            (HubState::Connected, "No reading yet"),
        ] {
            let snapshot = Snapshot {
                hub,
                ..connected(Vec::new())
            };
            let rows = limits_rows(&snapshot, "codex", now(), |_| String::new());

            assert!(
                matches!(&rows[..], [Row::Account { detail, .. }] if detail == expected),
                "{expected}"
            );
            assert_eq!(
                figure(&snapshot, "codex", now(), |_| String::new()).tooltip,
                format!("Codex, {}", expected.to_lowercase())
            );
        }
    }

    #[test]
    fn every_row_can_be_read_aloud() {
        let snapshot = connected(vec![
            MenuBarAccount {
                windows: vec![
                    MenuBarWindow {
                        pace: Some(MenuBarPace {
                            passed: 0.4,
                            runs_out_at: Some(from_now(3 * 1440)),
                        }),
                        ..window(70.0, 4 * 1440)
                    },
                    for_model("Fable", WEEK),
                ],
                ..account("codex", 0, Vec::new())
            },
            account("antigravity", 0, vec![for_model("Gemini", WEEK)]),
            account(
                "opencode",
                0,
                vec![MenuBarWindow {
                    minutes: Some(300),
                    ..window(20.0, 89)
                }],
            ),
        ]);
        let spoken: Vec<String> = rows(&snapshot, now(), |_| "Tue 6 Jan at 10:20 am".into())
            .iter()
            .map(Row::spoken)
            .collect();

        assert_eq!(
            spoken,
            [
                "FleetFrog. Connected",
                "studio. CPU 12%. Disk 72%",
                "Plan limits",
                "Codex, 30% left, Runs out 1 day early, Resets Tue 6 Jan at 10:20 am",
                "Codex, Fable, 70% left, Resets Tue 6 Jan at 10:20 am",
                "Antigravity, Gemini, 70% left, Resets Tue 6 Jan at 10:20 am",
                "OpenCode, 5 hours, 80% left, Resets Tue 6 Jan at 10:20 am",
            ]
        );
    }
}
