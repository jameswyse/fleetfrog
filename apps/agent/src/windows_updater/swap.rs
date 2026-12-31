use std::io::Result;
use std::path::Path;

use crate::windows_service::{Places, is_locked, once_unlocked, unless_missing};

fn replace_in_one_step(program: &str, with: &str, kept_as: &str) -> Result<()> {
    unless_missing(std::fs::remove_file(kept_as))?;
    std::fs::hard_link(program, kept_as)?;

    std::fs::rename(with, program).inspect_err(|_| {
        let _ = std::fs::remove_file(kept_as);
    })
}

fn replace_in_two_steps(program: &str, with: &str, kept_as: &str) -> Result<()> {
    once_unlocked(|| std::fs::rename(program, kept_as))?;

    once_unlocked(|| std::fs::rename(with, program)).inspect_err(|_| {
        let _ = once_unlocked(|| std::fs::rename(kept_as, program));
    })
}

fn replace(program: &str, with: &str, kept_as: &str) -> Result<()> {
    match once_unlocked(|| replace_in_one_step(program, with, kept_as)) {
        Err(error) if !is_locked(&error) => replace_in_two_steps(program, with, kept_as),
        result => result,
    }
}

fn is_there(path: &str) -> Result<bool> {
    Path::new(path).try_exists()
}

pub fn was_interrupted(places: &Places) -> Result<bool> {
    is_there(&places.previous_program())
}

pub fn install_new(places: &Places) -> Result<()> {
    replace(
        &places.program(),
        &places.new_program(),
        &places.previous_program(),
    )
}

pub fn put_back(places: &Places) -> Result<()> {
    replace(
        &places.program(),
        &places.previous_program(),
        &places.old_program(),
    )
}

pub fn keep_new(places: &Places) -> Result<()> {
    once_unlocked(|| std::fs::rename(places.previous_program(), places.old_program()))
}

#[cfg(test)]
mod tests {
    use std::os::windows::fs::OpenOptionsExt;
    use std::time::Duration;

    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

    use super::*;

    struct Installed(Places);

    impl Installed {
        fn with_new() -> Self {
            let folder = std::env::temp_dir().join(format!("fleetfrog-{}", crate::random_suffix()));

            std::fs::create_dir(&folder).unwrap();

            let places = Places::in_folder(folder);

            std::fs::write(places.program(), "working").unwrap();
            std::fs::write(places.new_program(), "new").unwrap();
            Self(places)
        }

        fn runs(&self) -> String {
            std::fs::read_to_string(self.0.program()).unwrap()
        }
    }

    impl Drop for Installed {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.0.folder());
        }
    }

    #[test]
    fn a_new_version_stays_on_trial_until_it_is_kept() {
        let installed = Installed::with_new();
        let places = &installed.0;

        assert!(!was_interrupted(places).unwrap());
        install_new(places).unwrap();
        assert_eq!(installed.runs(), "new");
        assert!(was_interrupted(places).unwrap());
        keep_new(places).unwrap();
        assert_eq!(installed.runs(), "new");
        assert!(!was_interrupted(places).unwrap());
    }

    #[test]
    fn the_previous_version_goes_back_from_every_step() {
        let installed = Installed::with_new();
        let places = &installed.0;

        install_new(places).unwrap();
        put_back(places).unwrap();
        assert_eq!(installed.runs(), "working");
        assert!(!was_interrupted(places).unwrap());

        std::fs::hard_link(places.program(), places.previous_program()).unwrap();
        assert!(was_interrupted(places).unwrap());
        put_back(places).unwrap();
        assert_eq!(installed.runs(), "working");
        assert!(!was_interrupted(places).unwrap());
    }

    #[test]
    fn two_steps_do_the_same_when_one_step_is_refused() {
        let installed = Installed::with_new();
        let places = &installed.0;
        let previous = places.previous_program();

        std::fs::hard_link(places.program(), &previous).unwrap();
        replace_in_two_steps(&places.program(), &places.new_program(), &previous).unwrap();
        assert_eq!(installed.runs(), "new");
        assert_eq!(std::fs::read_to_string(previous).unwrap(), "working");
    }

    #[test]
    fn a_program_someone_is_reading_is_replaced_once_they_finish() {
        let installed = Installed::with_new();
        let places = &installed.0;
        let read_without_sharing = |path: String| {
            let reader = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ)
                .open(path)
                .unwrap();

            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(500));
                drop(reader);
            })
        };

        let reading = read_without_sharing(places.program());

        install_new(places).unwrap();
        reading.join().unwrap();
        assert_eq!(installed.runs(), "new");

        let reading = read_without_sharing(places.previous_program());

        put_back(places).unwrap();
        reading.join().unwrap();
        assert_eq!(installed.runs(), "working");
        assert!(!was_interrupted(places).unwrap());
    }

    #[test]
    fn a_missing_download_leaves_the_working_version_in_place() {
        let installed = Installed::with_new();
        let places = &installed.0;

        std::fs::remove_file(places.new_program()).unwrap();
        assert!(install_new(places).is_err());
        assert_eq!(installed.runs(), "working");
        assert!(!was_interrupted(places).unwrap());
    }
}
