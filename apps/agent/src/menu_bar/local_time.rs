use objc2_foundation::{NSDate, NSDateFormatter, NSString};

use crate::time::Utc;

pub fn describe_locally(at: Utc) -> String {
    let formatter = NSDateFormatter::new();
    let date = NSDate::dateWithTimeIntervalSince1970(at.millis() as f64 / 1000.0);

    formatter.setLocalizedDateFormatFromTemplate(&NSString::from_str("EEEdMMMjmm"));
    formatter.stringFromDate(&date).to_string()
}
