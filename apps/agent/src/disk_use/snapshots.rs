use crate::disks::HomeDisk;

#[cfg(target_os = "macos")]
pub async fn count(disk: &HomeDisk) -> Option<usize> {
    if !disk.may_walk_home() {
        return None;
    }

    crate::process::run_tool("/usr/bin/tmutil", "/", &["listlocalsnapshots", "/"])
        .await
        .ok()
        .map(|output| time_machine_snapshots(&output))
}

#[cfg(not(target_os = "macos"))]
pub async fn count(_disk: &HomeDisk) -> Option<usize> {
    None
}

#[cfg(any(test, target_os = "macos"))]
fn time_machine_snapshots(output: &str) -> usize {
    output
        .lines()
        .filter(|line| line.starts_with("com.apple.TimeMachine."))
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_time_machine_snapshots_and_leaves_out_the_ones_updates_need() {
        let output = "Snapshots for disk /:
com.apple.TimeMachine.2026-06-10-101500.local
com.apple.os.update-0A1B2C
com.apple.TimeMachine.2026-06-10-111500.local
";

        assert_eq!(time_machine_snapshots(output), 2);
        assert_eq!(time_machine_snapshots("Snapshots for disk /:\n"), 0);
    }
}
