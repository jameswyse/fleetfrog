use super::messages::{HubState, Machine, Snapshot};
use crate::client::views::agent_name;
use crate::protocol::{MenuBarAccount, MenuBarPace, MenuBarReset, MenuBarWindow};
use crate::time::Utc;

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;
const NEAR_LIMIT: f64 = 90.0;
const MOST_LETTERS: usize = 100;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Moment {
    DayAndTime,
    DayAndHour,
    DayAndDate,
    Date,
}

pub trait LocalTime {
    fn format(&self, at: Utc, moment: Moment) -> String;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Plain,
    Ahead,
    Danger,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LimitRow {
    pub name: String,
    pub left: Option<Left>,
    pub time_left: Option<f64>,
    pub pace: Option<(String, Tone)>,
    pub reset: Option<String>,
    pub muted: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Left {
    pub percent: f64,
    pub text: String,
    pub near: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Row {
    Status {
        detail: String,
        unreachable: bool,
    },
    Machine(Machine),
    Account {
        tool: String,
        name: String,
        plan: Option<String>,
        limits: Vec<LimitRow>,
    },
}

impl Row {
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
            Row::Account {
                name, plan, limits, ..
            } => std::iter::once(name.clone())
                .chain(plan.clone())
                .chain(limits.iter().map(LimitRow::spoken))
                .collect::<Vec<_>>()
                .join(". "),
        }
    }
}

impl LimitRow {
    fn spoken(&self) -> String {
        [
            Some(self.name.clone()),
            self.left.as_ref().map(|left| left.text.clone()),
            self.pace.as_ref().map(|(text, _)| text.clone()),
            self.reset.clone(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(", ")
    }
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
        format!("{} ago", counted(passed / MINUTE, "minute"))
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
        (HubState::Unreachable { last_heard, .. }, _) => match last_heard {
            Some(at) => format!("Can't reach the hub. Last heard {}", describe_ago(*at, now)),
            None => "Can't reach the hub".into(),
        },
        (_, Some(activity)) => activity.clone(),
        (HubState::Connecting, None) => "Connecting to the hub".into(),
        (HubState::Connected, None) => "Connected".into(),
    }
}

pub fn rows(snapshot: &Snapshot, now: Utc, local: &impl LocalTime) -> Vec<Row> {
    let unreachable = matches!(snapshot.hub, HubState::Unreachable { .. });
    let mut rows = vec![
        Row::Status {
            detail: status(snapshot, now),
            unreachable,
        },
        Row::Machine(snapshot.machine.clone()),
    ];

    rows.extend(snapshot.limits.iter().map(|account| {
        Row::Account {
            tool: account.tool.clone(),
            name: agent_name(&account.tool).into(),
            plan: account.plan.clone(),
            limits: account
                .windows
                .iter()
                .map(|window| limit_row(window, unreachable || is_old(account, now), now, local))
                .collect(),
        }
    }));
    rows
}

fn is_old(account: &MenuBarAccount, now: Utc) -> bool {
    let longest = if account.tool == "grok-build" {
        2 * HOUR
    } else {
        20 * MINUTE
    };

    now.millis() - account.read_at.millis() >= longest
}

fn limit_row(window: &MenuBarWindow, muted: bool, now: Utc, local: &impl LocalTime) -> LimitRow {
    let over = window
        .resets_at
        .is_some_and(|at| at.millis() <= now.millis());
    let percent = (100.0 - window.used_percent).max(0.0);
    let near = !muted && window.used_percent >= NEAR_LIMIT;
    let pace = window.pace.as_ref().filter(|_| !muted && !over);
    let left = (!over).then(|| Left {
        percent,
        text: if percent > 0.0 && percent < 1.0 {
            "<1% left".into()
        } else {
            format!("{}% left", percent.floor())
        },
        near,
    });

    LimitRow {
        name: window.name.clone(),
        left,
        time_left: pace.map(|pace| 1.0 - pace.passed),
        pace: if over {
            Some(("Waiting for a new reading".into(), Tone::Plain))
        } else {
            describe_pace(pace, near, window.used_percent, now, local)
        },
        reset: window.resets_at.map(|at| describe_reset(at, now, local)),
        muted: muted || over,
    }
}

fn describe_pace(
    pace: Option<&MenuBarPace>,
    near: bool,
    used_percent: f64,
    now: Utc,
    local: &impl LocalTime,
) -> Option<(String, Tone)> {
    match pace {
        Some(MenuBarPace {
            runs_out_at: Some(at),
            ..
        }) => Some((
            describe_run_out(*at, now, local),
            if near { Tone::Danger } else { Tone::Ahead },
        )),
        _ if near && used_percent >= 100.0 => Some(("Limit reached".into(), Tone::Danger)),
        _ if near => Some(("Near limit".into(), Tone::Danger)),
        Some(pace) if pace.difference == 0 => Some(("On pace".into(), Tone::Plain)),
        Some(pace) => Some((format!("{}% to spare", -pace.difference), Tone::Plain)),
        None => None,
    }
}

fn describe_day(at: Utc, now: Utc, near: Moment, local: &impl LocalTime) -> String {
    let moment = if at.millis() - now.millis() < 6 * DAY {
        near
    } else {
        Moment::Date
    };

    local.format(at, moment)
}

fn describe_reset(at: Utc, now: Utc, local: &impl LocalTime) -> String {
    let left = at.millis() - now.millis();

    if left <= 0 {
        return "Has reset".into();
    }

    if left < MINUTE {
        return "Resets now".into();
    }

    if left >= DAY {
        return format!(
            "Resets {}",
            describe_day(at, now, Moment::DayAndTime, local)
        );
    }

    let minutes = left / MINUTE;
    let parts: Vec<String> = [(minutes / 60, "hour"), (minutes % 60, "minute")]
        .into_iter()
        .filter(|(count, _)| *count > 0)
        .map(|(count, unit)| counted(count, unit))
        .collect();

    format!("Resets in {}", parts.join(" "))
}

pub fn reset_title(reset: &MenuBarReset) -> String {
    let one = reset.limits.len() == 1;
    let news = match (reset.kind.as_str(), one) {
        ("early", true) => "limit reset early!",
        ("early", false) => "limits reset early!",
        (_, true) => "limit has reset!",
        (_, false) => "limits have reset!",
    };

    format!("{} {news}", agent_name(&reset.tool))
}

pub fn reset_body(reset: &MenuBarReset, local: &impl LocalTime) -> String {
    let which = (!reset.every_limit).then(|| listed(&reset.limits));
    let how = match reset.kind.as_str() {
        "early" if reset.every_limit => Some("A nice surprise".into()),
        "saved" => Some("Used a saved reset".into()),
        _ => None,
    };
    let next = reset
        .next_reset_at
        .map(|at| format!("Next reset {}", local.format(at, Moment::DayAndDate)));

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

fn describe_run_out(at: Utc, now: Utc, local: &impl LocalTime) -> String {
    let left = at.millis() - now.millis();

    if left <= 0 {
        "May have run out".into()
    } else if left >= DAY {
        format!(
            "Runs out about {}",
            describe_day(at, now, Moment::DayAndHour, local)
        )
    } else if left >= HOUR {
        let hours = (left / (HOUR / 2)) as f64 / 2.0;

        format!("Runs out in about {hours} hr")
    } else if left >= 10 * MINUTE {
        format!("Runs out in about {} min", left / (10 * MINUTE) * 10)
    } else {
        "Runs out soon".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::menu_bar::messages::Alert;
    use crate::menu_bar::settings::IconStyle;

    struct Named;

    impl LocalTime for Named {
        fn format(&self, _: Utc, moment: Moment) -> String {
            match moment {
                Moment::DayAndTime => "Tue 10:20 am",
                Moment::DayAndHour => "Tue 10 am",
                Moment::DayAndDate => "Mon 5 Jan",
                Moment::Date => "9 Jan",
            }
            .into()
        }
    }

    fn now() -> Utc {
        Utc::parse("2026-01-02T10:00:00Z").unwrap()
    }

    fn from_now(minutes: i64) -> Utc {
        Utc::from_millis(now().millis() + minutes * MINUTE)
    }

    fn window(
        used_percent: f64,
        resets_in: i64,
        pace: Option<(i32, Option<i64>)>,
    ) -> MenuBarWindow {
        MenuBarWindow {
            name: "Week".into(),
            used_percent,
            resets_at: Some(from_now(resets_in)),
            pace: pace.map(|(difference, runs_out)| MenuBarPace {
                passed: 0.4,
                difference,
                runs_out_at: runs_out.map(from_now),
            }),
        }
    }

    fn row(window: MenuBarWindow) -> LimitRow {
        limit_row(&window, false, now(), &Named)
    }

    fn snapshot(hub: HubState, activity: Option<&str>) -> Snapshot {
        Snapshot {
            visible: true,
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
                "Can't reach the hub. Last heard 1 minute ago",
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
    fn a_reset_notification_says_what_reset_how_and_when_the_next_one_is() {
        let words = |kind: &str, limits: &[&str], every_limit| {
            let reset = MenuBarReset {
                id: "pond".into(),
                tool: "codex".into(),
                kind: kind.into(),
                limits: limits.iter().map(|name| (*name).into()).collect(),
                every_limit,
                next_reset_at: Some(from_now(3 * 24 * 60)),
            };

            (reset_title(&reset), reset_body(&reset, &Named))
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
    fn words_a_reset_by_how_far_away_it_is() {
        for (minutes, expected) in [
            (0, "Has reset"),
            (1, "Resets in 1 minute"),
            (192, "Resets in 3 hours 12 minutes"),
            (120, "Resets in 2 hours"),
            (3 * 1440, "Resets Tue 10:20 am"),
            (6 * 1440, "Resets 9 Jan"),
        ] {
            assert_eq!(describe_reset(from_now(minutes), now(), &Named), expected);
        }
    }

    #[test]
    fn rounds_down_when_a_limit_runs_out() {
        for (minutes, expected) in [
            (0, "May have run out"),
            (9, "Runs out soon"),
            (59, "Runs out in about 50 min"),
            (119, "Runs out in about 1.5 hr"),
            (120, "Runs out in about 2 hr"),
            (2 * 1440, "Runs out about Tue 10 am"),
        ] {
            assert_eq!(describe_run_out(from_now(minutes), now(), &Named), expected);
        }
    }

    #[test]
    fn puts_a_shortfall_before_everything_except_a_run_out() {
        let pace = |used, pace| row(window(used, 600, pace)).pace;
        let plain = |text: &str| Some((text.to_string(), Tone::Plain));
        let danger = |text: &str| Some((text.to_string(), Tone::Danger));

        assert_eq!(pace(30.0, Some((-10, None))), plain("10% to spare"));
        assert_eq!(pace(40.0, Some((0, None))), plain("On pace"));
        assert_eq!(
            pace(60.0, Some((20, Some(90)))),
            Some(("Runs out in about 1.5 hr".into(), Tone::Ahead))
        );
        assert_eq!(
            pace(95.0, Some((55, Some(90)))),
            danger("Runs out in about 1.5 hr")
        );
        assert_eq!(pace(95.0, Some((-1, None))), danger("Near limit"));
        assert_eq!(pace(100.0, None), danger("Limit reached"));
        assert_eq!(pace(30.0, None), None);
    }

    #[test]
    fn never_rounds_a_little_left_down_to_nothing() {
        let text = |used| row(window(used, 600, None)).left.unwrap().text;

        assert_eq!(text(99.5), "<1% left");
        assert_eq!(text(48.2), "51% left");
        assert_eq!(text(120.0), "0% left");
    }

    #[test]
    fn a_limit_that_has_reset_waits_for_its_next_reading() {
        let row = row(window(95.0, -1, Some((10, Some(5)))));

        assert_eq!(row.left, None);
        assert_eq!(row.time_left, None);
        assert_eq!(
            row.pace,
            Some(("Waiting for a new reading".into(), Tone::Plain))
        );
        assert_eq!(row.reset.as_deref(), Some("Has reset"));
    }

    #[test]
    fn an_old_reading_makes_no_prediction() {
        let account = |tool: &str, age: i64| MenuBarAccount {
            tool: tool.into(),
            plan: None,
            read_at: from_now(-age),
            windows: vec![window(95.0, 600, Some((55, Some(90))))],
        };
        let limits = vec![
            account("codex", 19),
            account("codex", 20),
            account("grok-build", 119),
            account("grok-build", 120),
        ];
        let snapshot = Snapshot {
            limits,
            ..snapshot(HubState::Connected, None)
        };
        let muted: Vec<bool> = rows(&snapshot, now(), &Named)
            .into_iter()
            .filter_map(|row| match row {
                Row::Account { limits, .. } => Some(limits[0].muted && limits[0].pace.is_none()),
                _ => None,
            })
            .collect();

        assert_eq!(muted, [false, true, false, true]);
    }

    #[test]
    fn every_row_can_be_read_aloud() {
        let snapshot = Snapshot {
            limits: vec![MenuBarAccount {
                tool: "claude-code".into(),
                plan: Some("Max".into()),
                read_at: now(),
                windows: vec![window(30.0, 120, Some((-10, None)))],
            }],
            ..snapshot(HubState::Connected, None)
        };
        let spoken: Vec<String> = rows(&snapshot, now(), &Named)
            .iter()
            .map(Row::spoken)
            .collect();

        assert_eq!(
            spoken,
            [
                "FleetFrog. Connected",
                "studio. CPU 12%. Disk 72%",
                "Claude Code. Max. Week, 70% left, 10% to spare, Resets in 2 hours",
            ]
        );
    }
}
