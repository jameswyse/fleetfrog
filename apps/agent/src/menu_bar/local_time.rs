use objc2::rc::Retained;
use objc2_foundation::{NSDate, NSDateFormatter, NSLocale, NSString};

use super::wording::{LocalTime, Moment};
use crate::time::Utc;

const HOUR: i64 = 3_600_000;

pub struct MacClock {
    day_and_time: Retained<NSDateFormatter>,
    day_and_hour: Retained<NSDateFormatter>,
    day_and_date: Retained<NSDateFormatter>,
    date: Retained<NSDateFormatter>,
}

impl MacClock {
    pub fn new() -> Self {
        let twelve_hour = NSDateFormatter::dateFormatFromTemplate_options_locale(
            &NSString::from_str("j"),
            0,
            Some(&NSLocale::currentLocale()),
        )
        .is_some_and(|format| format.to_string().contains('a'));

        Self {
            day_and_time: formatter("EEEjmm"),
            day_and_hour: formatter(if twelve_hour { "EEEj" } else { "EEEjmm" }),
            day_and_date: formatter("EEEdMMM"),
            date: formatter("dMMM"),
        }
    }
}

impl LocalTime for MacClock {
    fn format(&self, at: Utc, moment: Moment) -> String {
        let (formatter, at) = match moment {
            Moment::DayAndTime => (&self.day_and_time, at),
            Moment::DayAndHour => (&self.day_and_hour, start_of_hour(at)),
            Moment::DayAndDate => (&self.day_and_date, at),
            Moment::Date => (&self.date, at),
        };
        let date = NSDate::dateWithTimeIntervalSince1970(at.millis() as f64 / 1000.0);

        formatter.stringFromDate(&date).to_string()
    }
}

fn formatter(template: &str) -> Retained<NSDateFormatter> {
    let formatter = NSDateFormatter::new();

    formatter.setLocalizedDateFormatFromTemplate(&NSString::from_str(template));
    formatter
}

fn start_of_hour(at: Utc) -> Utc {
    let offset = at.local_offset() * 1000;
    let local = at.millis() + offset;

    Utc::from_millis(local - local.rem_euclid(HOUR) - offset)
}
