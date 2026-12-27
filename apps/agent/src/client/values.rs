use super::terminal::Screen;
use crate::time::Utc;

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

const MINUTE: i64 = 60;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

pub fn count(value: u64) -> String {
    let digits = value.to_string();
    let mut out = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

pub fn counted(value: u64, one: &str, many: &str) -> String {
    format!("{} {}", count(value), if value == 1 { one } else { many })
}

fn scaled(value: f64, base: f64, units: &[&str], space: &str) -> String {
    let mut value = value;
    let mut unit = 0;
    while unit + 1 < units.len() && value >= base * 0.9995 {
        value /= base;
        unit += 1;
    }
    let digits = usize::from(unit > 0 && value < 9.95);
    format!("{value:.digits$}{space}{}", units[unit])
}

pub fn bytes(value: f64) -> String {
    scaled(value, 1000.0, &["B", "KB", "MB", "GB", "TB", "PB"], " ")
}

pub fn memory(value: f64) -> String {
    scaled(value, 1024.0, &["B", "KB", "MB", "GB", "TB"], " ")
}

pub fn tokens(value: f64) -> String {
    scaled(value, 1000.0, &["", "K", "M", "B"], "")
}

pub fn dollars(value: f64) -> String {
    if value > 0.0 && value < 0.01 {
        return "<$0.01".into();
    }
    let cents = (value * 100.0).round() as u64;
    format!("${}.{:02}", count(cents / 100), cents % 100)
}

pub fn percent(share: f64) -> String {
    let value = share * 100.0;
    if value > 0.0 && value < 1.0 {
        "<1%".into()
    } else {
        format!("{value:.0}%")
    }
}

pub fn bar(share: f64, wide: usize) -> String {
    let filled = (share.clamp(0.0, 1.0) * wide as f64).round() as usize;
    let filled = filled.max(usize::from(share > 0.0));
    format!("{}{}", "█".repeat(filled), "░".repeat(wide - filled))
}

pub fn duration(millis: f64) -> String {
    let seconds = (millis / 1000.0).round() as i64;
    if millis < 1000.0 {
        return format!("{millis:.0}ms");
    }
    if seconds < MINUTE {
        return format!("{seconds}s");
    }
    let (large, small, names) = if seconds < HOUR {
        (seconds / MINUTE, seconds % MINUTE, ["m", "s"])
    } else if seconds < DAY {
        (seconds / HOUR, seconds % HOUR / MINUTE, ["h", "m"])
    } else {
        (seconds / DAY, seconds % DAY / HOUR, ["d", "h"])
    };
    if small == 0 {
        format!("{large}{}", names[0])
    } else {
        format!("{large}{} {small}{}", names[0], names[1])
    }
}

pub fn day(date: &str) -> String {
    let parts: Vec<u32> = date
        .split('-')
        .filter_map(|part| part.parse().ok())
        .collect();
    match parts[..] {
        [year, month @ 1..=12, day] => format!("{day} {} {year}", MONTHS[month as usize - 1]),
        _ => date.to_owned(),
    }
}

impl Screen {
    fn local(&self, at: Utc) -> String {
        Utc::from_millis(at.millis() + (self.offset)(at) * 1000).format_iso()
    }

    pub fn date(&self, at: Utc) -> String {
        self.day(&self.local(at)[..10])
    }

    pub fn day(&self, date: &str) -> String {
        let written = day(date);
        let year = format!(" {}", &self.local(self.now)[..4]);
        written.strip_suffix(&year).unwrap_or(&written).to_owned()
    }

    pub fn clock(&self, at: Utc) -> String {
        self.local(at)[11..16].to_owned()
    }

    pub fn when(&self, at: Utc) -> String {
        let seconds = (at.millis() - self.now.millis()) / 1000;
        let distance = seconds.abs();
        let amount = match distance {
            0..MINUTE => return if seconds > 0 { "now" } else { "just now" }.into(),
            MINUTE..HOUR => format!("{}m", distance / MINUTE),
            HOUR..DAY => format!("{}h", distance / HOUR),
            _ if distance < 7 * DAY => format!("{}d", distance / DAY),
            _ => return self.date(at),
        };
        if seconds < 0 {
            format!("{amount} ago")
        } else {
            format!("in {amount}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::page::plain;
    use super::*;

    #[test]
    fn numbers_are_short_enough_to_compare() {
        assert_eq!(count(1_234_567), "1,234,567");
        assert_eq!(bytes(1_995_012_308_992.0), "2.0 TB");
        assert_eq!(bytes(657_129_996_288.0), "657 GB");
        assert_eq!(bytes(999_960.0), "1.0 MB");
        assert_eq!(memory(68_719_476_736.0), "64 GB");
        assert_eq!(tokens(66_900_000.0), "67M");
        assert_eq!(dollars(1234.5), "$1,234.50");
        assert_eq!(dollars(0.0055), "<$0.01");
        assert_eq!(percent(0.976), "98%");
        assert_eq!(duration(475_527.0), "7m 56s");
        assert_eq!(duration(3_600_000.0), "1h");
        assert_eq!(bar(0.5, 4), "██░░");
    }

    #[test]
    fn recent_times_are_relative_and_older_ones_are_local_dates() {
        let screen = plain(80);
        let when = |text| screen.when(Utc::parse(text).unwrap());
        assert_eq!(when("2026-06-10T01:59:30Z"), "just now");
        assert_eq!(when("2026-06-10T01:55:00Z"), "5m ago");
        assert_eq!(when("2026-06-10T05:00:00Z"), "in 3h");
        assert_eq!(when("2026-06-07T01:00:00Z"), "3d ago");
        assert_eq!(when("2026-05-31T15:00:00Z"), "1 Jun");
        assert_eq!(when("2025-12-31T15:00:00Z"), "1 Jan");
        assert_eq!(when("2025-12-30T15:00:00Z"), "31 Dec 2025");
    }
}
