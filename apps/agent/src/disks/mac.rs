use super::Filesystem;
use std::collections::{BTreeMap, HashSet};

pub(crate) struct Volume {
    pub point: String,
    pub source: String,
    apfs: bool,
    writable: bool,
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

fn attached(mut volumes: Vec<Volume>, home: &str, images: &str) -> Vec<Filesystem> {
    let image_devices: HashSet<_> = images
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter(|name| name.starts_with("/dev/disk"))
        .collect();
    let mut excluded = HashSet::new();
    let mut filesystems = BTreeMap::new();
    volumes.sort_by(|a, b| a.point.cmp(&b.point));
    for volume in volumes {
        if image_devices.contains(volume.source.as_str()) {
            continue;
        }
        let Some(device) = volume.source.strip_prefix("/dev/disk") else {
            continue;
        };
        let id = if volume.apfs {
            format!("/dev/disk{}", device.split('s').next().unwrap_or(device))
        } else {
            volume.source
        };
        let point = volume.point;
        if point == "/" || point == "/System/Volumes/Data" || super::is_within(home, &point) {
            excluded.insert(id);
        } else if volume.writable
            && std::path::Path::new(&point).parent() == Some(std::path::Path::new("/Volumes"))
        {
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

#[cfg(target_os = "macos")]
pub(super) async fn read_attached(home: String) -> Vec<crate::protocol::Disk> {
    let volumes = super::ask("mount table", mounted_volumes)
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    if !volumes
        .iter()
        .any(|v| v.writable && v.point.starts_with("/Volumes/"))
    {
        return Vec::new();
    }
    let images = crate::process::run_tool("/usr/bin/hdiutil", "/", &["info"])
        .await
        .unwrap_or_default();
    let drives = super::ask("home volume", move || {
        let resolved = std::fs::canonicalize(&home).ok();
        let home = resolved
            .as_deref()
            .and_then(|path| path.to_str())
            .unwrap_or(&home);
        attached(volumes, home, &images)
    })
    .await
    .unwrap_or_default();
    super::read_filesystems(drives, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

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
