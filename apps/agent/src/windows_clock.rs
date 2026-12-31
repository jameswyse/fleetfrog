use std::time::Duration;

use windows_sys::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime;

pub fn awake_for() -> Duration {
    let mut tenths_of_a_microsecond = 0;

    unsafe { QueryUnbiasedInterruptTime(&mut tenths_of_a_microsecond) };
    Duration::from_micros(tenths_of_a_microsecond / 10)
}
