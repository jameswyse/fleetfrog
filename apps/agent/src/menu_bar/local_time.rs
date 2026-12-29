use objc2_foundation::{NSDate, NSDateFormatter, NSString};

use crate::time::Utc;

pub fn describe_locally(at: Utc) -> String {
    format(at, "EEEdMMMjmm")
}

pub fn describe_day(at: Utc) -> String {
    format(at, "EEEdMMM")
}

fn format(at: Utc, template: &str) -> String {
    let formatter = NSDateFormatter::new();
    let date = NSDate::dateWithTimeIntervalSince1970(at.millis() as f64 / 1000.0);

    formatter.setLocalizedDateFormatFromTemplate(&NSString::from_str(template));
    formatter.stringFromDate(&date).to_string()
}
