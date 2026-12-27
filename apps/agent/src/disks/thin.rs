use super::{Disk, Filesystem, Space, ask, disk, list_storage};
use std::collections::BTreeMap;

pub(super) async fn disks(filesystems: &mut Vec<Filesystem>, home: Option<&str>) -> Vec<Disk> {
    if !std::path::Path::new("/sys/module/dm_thin_pool").is_dir() {
        return Vec::new();
    }
    let output = ask("lvs", || list_storage("lvs", &[
        "--noheadings", "--units", "b", "--nosuffix", "--separator", "|",
        "-o", "vg_name,lv_name,lv_attr,lv_size,data_percent,pool_lv,lv_kernel_major,lv_kernel_minor,lv_dm_path"
    ])).await;
    match output {
        Ok(Some(output)) => read(&output, filesystems, home),
        _ => Vec::new(),
    }
}

fn pool_space(size: &str, percent: &str) -> Option<Space> {
    let total_bytes = size.parse::<u64>().ok()?;
    let used = percent.parse::<f64>().ok()?;
    if total_bytes == 0 || !(0.0..=100.0).contains(&used) {
        return None;
    }
    let free_bytes = (total_bytes as f64 * ((100.0 - used) / 100.0)).round() as u64;
    Some(Space {
        total_bytes,
        free_bytes,
    })
}

fn read(output: &str, filesystems: &mut Vec<Filesystem>, home: Option<&str>) -> Vec<Disk> {
    let mut pools = BTreeMap::new();
    let mut volumes = BTreeMap::new();
    for line in output.lines() {
        let fields: Vec<_> = line.split('|').map(str::trim).collect();
        let [
            group,
            name,
            attrs,
            size,
            percent,
            pool,
            major,
            minor,
            device,
        ] = fields[..]
        else {
            continue;
        };
        if attrs.starts_with('t')
            && let Some(space) = pool_space(size, percent)
        {
            let name = format!("{group}/{name}");
            pools.insert(name.clone(), disk(name, space, false));
        } else if attrs.starts_with('V') && !pool.is_empty() {
            let pool = format!("{group}/{pool}");
            volumes.insert(format!("{major}:{minor}"), pool.clone());
            volumes.insert(format!("/dev/{group}/{name}"), pool.clone());
            if let Ok(minor) = minor.parse::<u32>() {
                volumes.insert(format!("/dev/dm-{minor}"), pool.clone());
            }
            volumes.insert(device.to_string(), pool);
        }
    }
    filesystems.retain(|filesystem| {
        let Some(pool) = volumes
            .get(&filesystem.id)
            .and_then(|name| pools.get_mut(name))
        else {
            return true;
        };
        let holds_home = home == Some(&filesystem.id);
        pool.holds_home |= holds_home;
        holds_home
    });
    pools.into_values().collect()
}

pub(super) fn combine(mut pools: Vec<Disk>, mut filesystems: Vec<Disk>) -> Vec<Disk> {
    if let Some(pool) = pools.iter_mut().find(|disk| disk.holds_home)
        && let Some(home) = filesystems.iter_mut().find(|disk| disk.holds_home)
    {
        home.thin_pool = Some(pool.name.clone());
        pool.holds_home = false;
    }
    filesystems.extend(pools);
    filesystems
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::disks::{local_filesystems, parse_mounts};

    #[test]
    fn reports_thin_pools_and_keeps_the_home_filesystem_for_alerts() {
        let mounts = parse_mounts(
            "20 1 253:1 / / rw - ext4 /dev/mapper/os-root rw\n21 1 0:46 /@home /home rw - btrfs /dev/mapper/vg-home rw\n22 1 253:5 / /data rw - xfs /dev/mapper/vg-data rw\n23 1 0:47 / /projects rw - btrfs /dev/dm-4 rw\n24 1 0:48 / /code rw - btrfs /dev/vg/home rw",
        );
        let mut disks = local_filesystems(&mounts);
        let output = "  os|root|-wi-a-----|12000|||253|1|/dev/mapper/os-root
  vg|home|Vwi-a-tz--|9000|10.00|store|253|4|/dev/mapper/vg-home
  vg|data|Vwi-a-tz--|10000|40.00|store|253|5|/dev/mapper/vg-data
  vg|store|twi-aotz--|8000|62.50||253|2|/dev/mapper/vg-store
  other|store|twi-aotz--|1000|0.00||253|6|/dev/mapper/other-store
  other|offline|twi---tz--|1000|||||";
        let pools = read(output, &mut disks, Some("/dev/mapper/vg-home"));
        assert_eq!(disks.len(), 2);
        assert!(disks.iter().any(|disk| disk.point == "/home"));
        assert!(disks.iter().any(|disk| disk.point == "/"));
        assert_eq!(pools.len(), 2);
        let home = pools.iter().find(|disk| disk.holds_home).unwrap();
        assert_eq!(home.name, "vg/store");
        assert_eq!((home.total_bytes, home.free_bytes), (8000, 3000));
        let other = pools.iter().find(|disk| !disk.holds_home).unwrap();
        assert_eq!(
            (other.name.as_str(), other.free_bytes),
            ("other/store", 1000)
        );
        let filesystem = disk(
            "/home".into(),
            Space {
                total_bytes: 100,
                free_bytes: 5,
            },
            true,
        );
        let combined = combine(pools, vec![filesystem]);
        assert_eq!(combined[0].thin_pool.as_deref(), Some("vg/store"));
        assert_eq!(combined[0].free_bytes, 5);
        assert_eq!(combined.iter().filter(|disk| disk.holds_home).count(), 1);
    }

    #[test]
    fn a_missing_or_invalid_pool_reading_keeps_the_mounted_filesystem() {
        for reading in ["", "invalid", "NaN", "110.0"] {
            let mut disks = vec![Filesystem {
                id: "253:4".into(),
                name: "/home".into(),
                point: "/home".into(),
            }];
            let output = format!(
                "vg|home|Vwi-a-tz--|9000|10.00|store|253|4|/dev/mapper/vg-home\nvg|store|twi-aotz--|8000|{reading}||253|2|/dev/mapper/vg-store"
            );
            assert!(read(&output, &mut disks, Some("253:4")).is_empty());
            assert_eq!(disks.len(), 1);
        }
    }
}
