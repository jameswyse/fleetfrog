use super::Filesystem;
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Volume {
    pub point: String,
    pub source: String,
    apfs: bool,
    writable: bool,
}

impl Volume {
    fn candidate(&self) -> bool {
        self.writable
            && self.source.starts_with("/dev/disk")
            && std::path::Path::new(&self.point).parent() == Some(std::path::Path::new("/Volumes"))
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn mounted_volumes() -> Option<Vec<Volume>> {
    let mut capacity = 32;
    loop {
        let mut records = Vec::<libc::statfs>::with_capacity(capacity);
        let bytes = (capacity * size_of::<libc::statfs>()).try_into().ok()?;
        let count = unsafe { libc::getfsstat(records.as_mut_ptr(), bytes, libc::MNT_NOWAIT) };
        let count = usize::try_from(count).ok()?;
        if count >= capacity {
            capacity *= 2;
            continue;
        }
        unsafe { records.set_len(count) };
        let mut volumes = Vec::with_capacity(count);
        for record in records {
            let point = unsafe { std::ffi::CStr::from_ptr(record.f_mntonname.as_ptr()) };
            let source = unsafe { std::ffi::CStr::from_ptr(record.f_mntfromname.as_ptr()) };
            let kind = unsafe { std::ffi::CStr::from_ptr(record.f_fstypename.as_ptr()) };
            volumes.push(Volume {
                point: point.to_string_lossy().into_owned(),
                source: source.to_string_lossy().into_owned(),
                apfs: kind.to_bytes() == b"apfs",
                writable: record.f_flags as libc::c_int & (libc::MNT_LOCAL | libc::MNT_RDONLY)
                    == libc::MNT_LOCAL,
            });
        }
        return Some(volumes);
    }
}

fn attached(mut volumes: Vec<Volume>, home: &str, images: &str, roles: &str) -> Vec<Filesystem> {
    let image_devices: HashSet<_> = images
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter(|name| name.starts_with("/dev/disk"))
        .collect();
    let container =
        |device: &str| format!("/dev/disk{}", device.split('s').next().unwrap_or(device));
    let mut excluded: HashSet<_> = roles
        .lines()
        .filter_map(|line| {
            let (_, role) = line.split_once("APFS Volume Disk (Role):")?;
            let device = role
                .trim()
                .strip_suffix(" (Backup)")?
                .strip_prefix("disk")?;
            Some(container(device))
        })
        .collect();
    let mut filesystems = BTreeMap::new();
    volumes.sort_by(|a, b| a.point.cmp(&b.point));
    for volume in volumes {
        if image_devices.contains(volume.source.as_str()) {
            continue;
        }
        let Some(device) = volume.source.strip_prefix("/dev/disk") else {
            continue;
        };
        let candidate = volume.candidate();
        let id = if volume.apfs {
            container(device)
        } else {
            volume.source
        };
        let point = volume.point;
        if point == "/" || point == "/System/Volumes/Data" || super::is_within(home, &point) {
            excluded.insert(id);
        } else if candidate {
            filesystems.entry(id).or_insert(point);
        }
    }
    filesystems
        .into_iter()
        .filter(|(id, _)| !excluded.contains(id))
        .map(|(id, point)| Filesystem {
            id,
            name: point.clone(),
            point,
        })
        .collect()
}

#[derive(Default)]
struct DriveList {
    mounts: Vec<Volume>,
    drives: Vec<Filesystem>,
}

impl DriveList {
    async fn refresh(
        &mut self,
        mounts: Vec<Volume>,
        identify: impl AsyncFnOnce(Vec<Volume>) -> Option<Vec<Filesystem>>,
    ) -> Vec<Filesystem> {
        if self.mounts == mounts {
            return self.drives.clone();
        }
        let mut drives = Vec::new();
        if mounts.iter().any(Volume::candidate) {
            let Some(found) = identify(mounts.clone()).await else {
                return Vec::new();
            };
            drives = found;
        }
        self.mounts = mounts;
        self.drives = drives.clone();
        drives
    }
}

#[cfg(target_os = "macos")]
async fn identify(volumes: Vec<Volume>, home: String) -> Option<Vec<Filesystem>> {
    use crate::process::run_tool;
    let (images, roles) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        tokio::try_join!(run_tool("/usr/bin/hdiutil", "/", &["info"]), async {
            if volumes.iter().any(|v| v.apfs && v.candidate()) {
                run_tool("/usr/sbin/diskutil", "/", &["apfs", "list"]).await
            } else {
                Ok(String::new())
            }
        })
    })
    .await
    .ok()?
    .ok()?;
    super::ask("home volume", move || {
        let resolved = std::fs::canonicalize(&home).ok();
        let home = resolved
            .as_deref()
            .and_then(|path| path.to_str())
            .unwrap_or(&home);
        attached(volumes, home, &images, &roles)
    })
    .await
    .ok()
}

#[cfg(target_os = "macos")]
pub(super) async fn read_attached(home: String) -> Vec<crate::protocol::Disk> {
    static LIST: tokio::sync::Mutex<DriveList> = tokio::sync::Mutex::const_new(DriveList {
        mounts: Vec::new(),
        drives: Vec::new(),
    });
    let volumes = super::ask("mount table", mounted_volumes)
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    let drives = LIST
        .lock()
        .await
        .refresh(volumes, async |volumes| identify(volumes, home).await)
        .await;
    super::read_filesystems(drives, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_time_machine_even_if_another_volume_shares_its_space() {
        let volume = |name: &str, device: &str| Volume {
            point: format!("/Volumes/{name}"),
            source: format!("/dev/{device}"),
            apfs: true,
            writable: true,
        };
        let volumes = vec![
            volume("Archive", "disk5s1"),
            volume("Backups", "disk5s2"),
            volume("Projects", "disk6s1"),
        ];
        let roles = "    |   APFS Volume Disk (Role):   disk5s1 (No specific role)
        APFS Volume Disk (Role):   disk5s2 (Backup)";
        let disks = attached(volumes, "/Users/test", "", roles);
        assert_eq!(disks.len(), 1);
        assert_eq!(disks[0].point, "/Volumes/Projects");
    }

    #[tokio::test]
    async fn checks_drive_types_again_only_after_a_mount_change() {
        let mut list = DriveList::default();
        let mounts = vec![Volume {
            point: "/Volumes/Drive".into(),
            source: "/dev/disk5s1".into(),
            apfs: true,
            writable: true,
        }];
        let probe = async |mounts| Some(attached(mounts, "/Users/test", "", ""));
        assert!(
            list.refresh(mounts.clone(), async |_| None)
                .await
                .is_empty()
        );
        assert_eq!(list.refresh(mounts.clone(), probe).await.len(), 1);
        let unexpected = async |_| panic!("mounts did not change or no drives are attached");
        assert_eq!(list.refresh(mounts.clone(), unexpected).await.len(), 1);
        let mut nested = mounts.clone();
        nested[0].point.push_str("/nested");
        assert!(list.refresh(nested, unexpected).await.is_empty());
        assert!(list.refresh(Vec::new(), unexpected).await.is_empty());
        assert!(
            list.refresh(mounts, async |_| Some(Vec::new()))
                .await
                .is_empty()
        );
    }

    #[test]
    fn counts_writable_local_drives_once_per_container() {
        let volume = |point: &str, source: &str, apfs, writable| Volume {
            point: point.into(),
            source: source.into(),
            apfs,
            writable,
        };
        let volumes = vec![
            volume("/", "/dev/disk3s1s1", true, false),
            volume("/System/Volumes/Data", "/dev/disk3s5", true, true),
            volume("/Volumes/Shared", "/dev/disk3s6", true, true),
            volume("/Volumes/Projects", "/dev/disk4s1", true, true),
            volume("/Volumes/Archive", "/dev/disk4s2", true, true),
            volume("/Volumes/Photos", "/dev/disk5s1", false, true),
            volume("/Volumes/Music", "/dev/disk5s2", false, true),
            volume("/Volumes/Home", "/dev/disk6s2", true, true),
            volume("/Volumes/Scratch", "/dev/disk9s1", true, true),
            volume("/Volumes/Installer", "/dev/disk7s1", false, false),
            volume("/Volumes/Remote", "//server/share", false, true),
            volume("/Volumes/Projects/nested", "/dev/disk8s1", false, true),
        ];
        let mut disks: Vec<_> = attached(
            volumes,
            "/Volumes/Home/person",
            "/dev/disk9\tGUID_partition_scheme\n/dev/disk9s1\tApple_APFS\t/Volumes/Scratch",
            "",
        )
        .into_iter()
        .map(|disk| disk.point)
        .collect();
        disks.sort();
        assert_eq!(
            disks,
            ["/Volumes/Archive", "/Volumes/Music", "/Volumes/Photos"]
        );
    }
}
