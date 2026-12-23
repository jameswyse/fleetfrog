//! Writing the agent's own files.

use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;

/// Replaces a file only the current user can read, in one step, so a crash or a full disk leaves
/// the earlier version instead of half a file.
pub fn replace_private(path: &str, contents: &[u8]) -> std::io::Result<()> {
    let staged = format!("{path}.{}.tmp", crate::random_suffix());
    let replaced = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&staged)
        .and_then(|mut file| file.write_all(contents).and_then(|()| file.sync_all()))
        .and_then(|()| std::fs::rename(&staged, path));

    if replaced.is_err() {
        let _ = std::fs::remove_file(&staged);
    }

    replaced
}

#[cfg(test)]
mod tests {
    use super::replace_private;
    use crate::test_support::Sandbox;

    #[test]
    fn replacing_a_file_never_changes_the_earlier_version() {
        let home = Sandbox::new();
        let (record, earlier) = (home.path("record"), home.path("earlier"));
        std::fs::write(&record, "one").unwrap();
        std::fs::hard_link(&record, &earlier).unwrap();

        replace_private(&record, b"two").unwrap();

        assert_eq!(std::fs::read_to_string(&record).unwrap(), "two");
        assert_eq!(std::fs::read_to_string(&earlier).unwrap(), "one");
    }
}
