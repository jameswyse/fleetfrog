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
