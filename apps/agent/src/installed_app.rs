use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::instance;

const PROGRAM: &str = "Contents/MacOS/FleetFrog";
const CHECK_EVERY: Duration = Duration::from_secs(15);
const CHECKS_IN_A_MINUTE: u32 = 4;

pub fn identifier() -> String {
    instance::named("net.fleetfrog.app")
}

pub fn around(program: &Path) -> Option<&Path> {
    if !cfg!(target_os = "macos") || !program.ends_with(PROGRAM) {
        return None;
    }

    program
        .ancestors()
        .nth(3)
        .filter(|app| app.extension().is_some_and(|extension| extension == "app"))
}

pub fn program_in(app: &Path) -> PathBuf {
    app.join(PROGRAM)
}

async fn is_missing_at_the_next_check(app: &Path) -> bool {
    tokio::time::sleep(CHECK_EVERY).await;
    matches!(app.try_exists(), Ok(false))
}

pub async fn stays_missing(app: &Path) -> bool {
    for _ in 0..CHECKS_IN_A_MINUTE {
        if !is_missing_at_the_next_check(app).await {
            return false;
        }
    }

    true
}

pub async fn removed(program: &Path) {
    let Some(app) = around(program) else {
        return std::future::pending().await;
    };

    while !(is_missing_at_the_next_check(app).await && stays_missing(app).await) {}
}

pub fn is_sealed(app: &Path) -> bool {
    std::process::Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict"])
        .arg(app)
        .output()
        .is_ok_and(|checked| checked.status.success())
}

#[cfg(target_os = "macos")]
pub fn swap(first: &Path, second: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let first = CString::new(first.as_os_str().as_bytes())?;
    let second = CString::new(second.as_os_str().as_bytes())?;

    match unsafe { libc::renamex_np(first.as_ptr(), second.as_ptr(), libc::RENAME_SWAP) } {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

#[cfg(not(target_os = "macos"))]
pub fn swap(_: &Path, _: &Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    #[test]
    fn finds_the_app_only_around_its_own_program() {
        let around = |program: &str| around(Path::new(program)).map(Path::to_path_buf);

        assert_eq!(
            around("/Applications/FleetFrog.app/Contents/MacOS/FleetFrog"),
            Some("/Applications/FleetFrog.app".into())
        );
        assert_eq!(
            around("/Applications/Frog 2.app/Contents/MacOS/FleetFrog"),
            Some("/Applications/Frog 2.app".into())
        );
        assert_eq!(around("/Users/kermit/.local/bin/fleetfrog"), None);
        assert_eq!(
            around("/Applications/FleetFrog/Contents/MacOS/FleetFrog"),
            None
        );
        assert_eq!(
            around("/Applications/FleetFrog.app/Contents/MacOS/other"),
            None
        );
    }

    #[tokio::test(start_paused = true)]
    async fn an_app_is_removed_only_after_a_minute_away() {
        let home = Sandbox::new();
        let app = PathBuf::from(home.path("FleetFrog.app"));
        let program = program_in(&app);
        let start = tokio::time::Instant::now();

        std::fs::create_dir(&app).unwrap();
        tokio::join!(removed(&program), async {
            tokio::time::sleep(Duration::from_secs(14)).await;
            std::fs::remove_dir(&app).unwrap();
            tokio::time::sleep(Duration::from_secs(59)).await;
            std::fs::create_dir(&app).unwrap();
            tokio::time::sleep(Duration::from_secs(20)).await;
            std::fs::remove_dir(&app).unwrap();
        });

        assert_eq!(start.elapsed(), Duration::from_secs(165));
    }
}
