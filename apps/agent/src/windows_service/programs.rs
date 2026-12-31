use std::io::{Error, ErrorKind, Result};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION;
use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_DELAY_UNTIL_REBOOT, MoveFileExW};

use super::Places;
use crate::windows_text::wide;

const BUILT_IN_TRAY: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/fleetfrog-tray.exe"));

pub fn unless_missing(result: Result<()>) -> Result<()> {
    match result {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

const LONGEST_LOCK: Duration = Duration::from_secs(60);
const BETWEEN_TRIES: Duration = Duration::from_millis(250);

pub fn is_locked(error: &Error) -> bool {
    error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32)
}

pub fn once_unlocked(step: impl Fn() -> Result<()>) -> Result<()> {
    let deadline = Instant::now() + LONGEST_LOCK;

    loop {
        match step() {
            Err(error) if is_locked(&error) && Instant::now() < deadline => {
                std::thread::sleep(BETWEEN_TRIES);
            }
            result => return result,
        }
    }
}

pub fn delete_at_restart(path: &str) -> Result<()> {
    let marked = unsafe {
        MoveFileExW(
            wide(path).as_ptr(),
            std::ptr::null(),
            MOVEFILE_DELAY_UNTIL_REBOOT,
        )
    };

    if marked == 0 {
        Err(Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn remove_program(program: &str) -> Result<()> {
    match unless_missing(std::fs::remove_file(program)) {
        Ok(()) => Ok(()),
        Err(_) => {
            let aside = format!("{program}.{}.old", crate::random_suffix());

            once_unlocked(|| std::fs::rename(program, &aside))?;

            let _ = delete_at_restart(&aside);

            Ok(())
        }
    }
}

pub fn replace_program(program: &str, save: impl FnOnce(&str) -> Result<()>) -> Result<()> {
    let staged = format!("{program}.{}.new", crate::random_suffix());
    let saved = save(&staged)
        .and_then(|()| remove_program(program))
        .and_then(|()| once_unlocked(|| std::fs::rename(&staged, program)));

    if saved.is_err() {
        let _ = std::fs::remove_file(&staged);
    }

    saved
}

pub fn write_through(path: &str, contents: &[u8]) -> Result<()> {
    std::fs::write(path, contents)?;
    std::fs::OpenOptions::new()
        .write(true)
        .open(path)?
        .sync_all()
}

pub fn built_in_tray() -> Result<&'static [u8]> {
    if BUILT_IN_TRAY.is_empty() {
        Err(Error::other("this build of FleetFrog doesn't include it"))
    } else {
        Ok(BUILT_IN_TRAY)
    }
}

pub fn save_tray() -> Result<()> {
    let tray = built_in_tray()?;

    replace_program(&Places::find()?.tray(), |staged| {
        write_through(staged, tray)
    })
}

fn is_replaced_program(name: &str) -> bool {
    name.starts_with("fleetfrog") && [".new", ".old"].iter().any(|end| name.ends_with(end))
}

pub fn replaced_programs(places: &Places) -> Result<Vec<String>> {
    let entries = match std::fs::read_dir(places.folder()) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };

    let mut replaced = Vec::new();

    for entry in entries {
        let entry = entry?;

        if is_replaced_program(&entry.file_name().to_string_lossy()) {
            replaced.push(entry.path().to_string_lossy().into_owned());
        }
    }

    Ok(replaced)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_programs_an_update_replaced() {
        let folder = std::env::temp_dir().join(format!("fleetfrog-{}", crate::random_suffix()));
        let places = Places::in_folder(folder.clone());
        let mut replaced = vec![
            places.new_program(),
            places.old_program(),
            format!("{}.0123456789abcdef.old", places.tray()),
        ];

        assert!(replaced_programs(&places).unwrap().is_empty());
        std::fs::create_dir(&folder).unwrap();

        for path in
            replaced
                .iter()
                .chain(&[places.program(), places.tray(), places.previous_program()])
        {
            std::fs::write(path, "").unwrap();
        }

        let mut found = replaced_programs(&places).unwrap();

        found.sort();
        replaced.sort();
        assert_eq!(found, replaced);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
