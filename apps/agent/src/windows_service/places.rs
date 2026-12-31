use std::io::{Error, Result};
use std::path::PathBuf;

use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::UI::Shell::{FOLDERID_ProgramFiles, SHGetKnownFolderPath};

pub struct Places {
    folder: PathBuf,
}

impl Places {
    pub fn find() -> Result<Places> {
        let mut path = std::ptr::null_mut();
        let result = unsafe {
            SHGetKnownFolderPath(&FOLDERID_ProgramFiles, 0, std::ptr::null_mut(), &mut path)
        };
        let found = if result == 0 {
            let length = (0..)
                .take_while(|index| unsafe { *path.add(*index) } != 0)
                .count();
            let program_files =
                String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(path, length) });

            Ok(Places {
                folder: PathBuf::from(program_files).join("FleetFrog"),
            })
        } else {
            Err(Error::from_raw_os_error(result))
        };

        unsafe { CoTaskMemFree(path.cast()) };
        found
    }

    #[cfg(test)]
    pub fn in_folder(folder: PathBuf) -> Places {
        Places { folder }
    }

    fn inside(&self, name: &str) -> String {
        self.folder.join(name).to_string_lossy().into_owned()
    }

    pub fn folder(&self) -> String {
        self.folder.to_string_lossy().into_owned()
    }

    pub fn program(&self) -> String {
        self.inside("fleetfrog.exe")
    }

    pub fn new_program(&self) -> String {
        self.inside("fleetfrog.exe.new")
    }

    pub fn previous_program(&self) -> String {
        self.inside("fleetfrog.exe.previous")
    }

    pub fn old_program(&self) -> String {
        self.inside("fleetfrog.exe.old")
    }

    pub fn tray(&self) -> String {
        self.inside("fleetfrog-tray.exe")
    }

    pub fn settings(&self) -> String {
        self.inside("settings")
    }

    pub fn pairing(&self) -> String {
        self.inside(r"settings\agent.json")
    }

    pub fn learned_certificate_from_setup(&self) -> String {
        self.inside(r"settings\hub-certificate.json")
    }

    pub fn activity(&self) -> String {
        self.inside("log")
    }

    pub fn log(&self) -> String {
        self.inside(r"log\agent.log")
    }

    pub fn connection(&self) -> String {
        self.inside(r"log\connection")
    }

    pub fn learned_certificate(&self) -> String {
        self.inside(r"log\hub-certificate.json")
    }

    pub fn reported_update_failure(&self) -> String {
        self.inside(r"log\reported-update-failure")
    }

    pub fn hub(&self) -> String {
        self.inside("updater-hub.json")
    }

    pub fn update_failure(&self) -> String {
        self.inside("updater-failure.json")
    }

    pub fn update_log(&self) -> String {
        self.inside("updater.log")
    }

    pub fn rotated_update_log(&self) -> String {
        self.inside("updater.log.1")
    }
}
