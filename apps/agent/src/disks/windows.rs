use windows_sys::Win32::Storage::FileSystem::{
    GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, QueryDosDeviceW,
};
use windows_sys::Win32::System::WindowsProgramming::DRIVE_FIXED;

use crate::core_protocol::Disk;
use crate::paths;
use crate::windows_text::{narrow, wide};

const SUBSTITUTED_FOLDER: &str = r"\??\";

fn device_behind(drive: &str) -> Option<String> {
    let mut target = [0u16; 1024];
    let length = unsafe {
        QueryDosDeviceW(
            wide(drive).as_ptr(),
            target.as_mut_ptr(),
            target.len() as u32,
        )
    };

    (length > 0).then(|| narrow(&target))
}

fn is_fixed_disk(drive: &str) -> bool {
    let kind = unsafe { GetDriveTypeW(wide(&format!("{drive}\\")).as_ptr()) };

    kind == DRIVE_FIXED
        && device_behind(drive).is_some_and(|device| !device.starts_with(SUBSTITUTED_FOLDER))
}

fn read_disk(drive: String, home: &str) -> Option<Disk> {
    let (mut free_bytes, mut total_bytes) = (0, 0);
    let read = unsafe {
        GetDiskFreeSpaceExW(
            wide(&format!("{drive}\\")).as_ptr(),
            &mut free_bytes,
            &mut total_bytes,
            std::ptr::null_mut(),
        )
    };

    (read != 0 && total_bytes > 0).then(|| Disk {
        holds_home: home
            .get(..drive.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(&drive)),
        name: drive,
        thin_pool: None,
        total_bytes,
        free_bytes,
        purgeable_bytes: 0,
    })
}

fn read_fixed_disks() -> Vec<Disk> {
    let mounted = unsafe { GetLogicalDrives() };
    let home = paths::home();

    (b'A'..=b'Z')
        .enumerate()
        .filter(|(index, _)| mounted & (1 << index) != 0)
        .map(|(_, letter)| format!("{}:", char::from(letter)))
        .filter(|drive| is_fixed_disk(drive))
        .filter_map(|drive| read_disk(drive, &home))
        .collect()
}

pub async fn read_disks() -> Vec<Disk> {
    tokio::task::spawn_blocking(read_fixed_disks)
        .await
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reports_the_disk_that_holds_the_home_folder() {
        let disks = read_disks().await;
        let home: Vec<_> = disks.iter().filter(|disk| disk.holds_home).collect();

        assert_eq!(home.len(), 1, "{disks:?}");
        assert!(home[0].free_bytes < home[0].total_bytes);
    }

    #[test]
    #[expect(clippy::disallowed_methods, reason = "a test may open a window")]
    fn leaves_out_a_folder_given_a_drive_letter() {
        let folder = std::env::temp_dir();
        let subst = |arguments: &[&std::ffi::OsStr]| {
            std::process::Command::new("subst")
                .args(arguments)
                .status()
                .unwrap()
        };

        assert!(subst(&["B:".as_ref(), folder.as_os_str()]).success());
        let kind = unsafe { GetDriveTypeW(wide("B:\\").as_ptr()) };
        let disks = read_fixed_disks();
        assert!(subst(&["B:".as_ref(), "/D".as_ref()]).success());

        assert_eq!(kind, DRIVE_FIXED);
        assert!(disks.iter().all(|disk| disk.name != "B:"), "{disks:?}");
    }
}
