//! Writing the agent's own files.

use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

pub fn create_private_folder(folder: &str) -> std::io::Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(folder)
}

pub fn make_folder_private(folder: &str) -> std::io::Result<()> {
    std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))
}

pub fn check_writable(folder: &str) -> std::io::Result<()> {
    let path = std::ffi::CString::new(folder).unwrap_or_default();

    // SAFETY: `access` only reads the NUL-terminated path.
    if unsafe { libc::access(path.as_ptr(), libc::W_OK) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

pub fn refuse_linked_settings(path: &str) -> std::io::Result<()> {
    if Path::new(&crate::paths::dirname(path)) == Path::new(&crate::config::config_directory())
        && Path::new(path)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    {
        match std::fs::symlink_metadata(path) {
            Ok(metadata) if metadata.is_symlink() || metadata.nlink() > 1 => {
                return Err(std::io::Error::other(format!(
                    "Move the settings file to {path} and remove any other links before saving."
                )));
            }
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }

    Ok(())
}

/// Replaces a file only the current user can read, in one step, so a crash or a full disk leaves
/// the earlier version instead of half a file.
pub fn replace_private(path: &str, contents: &[u8]) -> std::io::Result<()> {
    refuse_linked_settings(path)?;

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
