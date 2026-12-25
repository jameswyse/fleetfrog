use std::collections::{BTreeMap, HashSet};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::join_all;

use crate::paths;
use crate::process::run_tool;
use crate::protocol::Disk;

const ANSWER_LIMIT: Duration = Duration::from_secs(10);
const ZFS_POOLS: &str = "/proc/spl/kstat/zfs";
const SYSTEM_TOOLS: &str = "/usr/local/sbin:/usr/sbin:/sbin";

struct Space {
    total_bytes: u64,
    free_bytes: u64,
}

fn space_at(folder: &str) -> Option<Space> {
    let path = std::ffi::CString::new(folder).ok()?;

    // SAFETY: `statvfs` fills the zeroed struct for the NUL-terminated path.
    let stats = unsafe {
        let mut stats: libc::statvfs = std::mem::zeroed();

        if libc::statvfs(path.as_ptr(), &mut stats) != 0 {
            return None;
        }

        stats
    };
    let block = stats.f_frsize as u64;

    Some(Space {
        total_bytes: stats.f_blocks as u64 * block,
        free_bytes: stats.f_bavail as u64 * block,
    })
    .filter(|space| space.total_bytes > 0)
}

#[derive(Clone, Debug)]
struct Mount {
    device_number: String,
    subtree: String,
    point: String,
    kind: String,
    source: String,
    subvolume: Option<String>,
}

fn unescape(field: &str) -> String {
    [
        ("\\040", " "),
        ("\\011", "\t"),
        ("\\012", "\n"),
        ("\\134", "\\"),
    ]
    .iter()
    .fold(field.to_string(), |text, (escaped, character)| {
        text.replace(escaped, character)
    })
}

fn parse_mount(line: &str) -> Option<Mount> {
    let (mount, filesystem) = line.split_once(" - ")?;
    let mount: Vec<&str> = mount.split(' ').collect();
    let [_, _, device_number, subtree, point, ..] = mount[..] else {
        return None;
    };
    let mut filesystem = filesystem.split(' ');

    Some(Mount {
        device_number: device_number.to_string(),
        subtree: unescape(subtree),
        point: unescape(point),
        kind: filesystem.next()?.to_string(),
        source: unescape(filesystem.next()?),
        subvolume: filesystem
            .next()
            .into_iter()
            .flat_map(|options| options.split(','))
            .find_map(|option| option.strip_prefix("subvol="))
            .map(unescape),
    })
}

fn parse_mounts(mountinfo: &str) -> Vec<Mount> {
    mountinfo.lines().filter_map(parse_mount).collect()
}

fn is_within(path: &str, folder: &str) -> bool {
    folder == "/"
        || path
            .strip_prefix(folder)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

impl Mount {
    fn is_boot(&self) -> bool {
        is_within(&self.point, "/boot") || is_within(&self.point, "/efi")
    }

    fn is_zfs(&self) -> bool {
        self.kind == "zfs"
    }

    fn is_local_disk(&self) -> bool {
        self.source.strip_prefix("/dev/").is_some_and(|device| {
            !["loop", "ram", "zram", "fuse"]
                .iter()
                .any(|pseudo| device.starts_with(pseudo))
        }) && !matches!(
            self.kind.as_str(),
            "squashfs" | "erofs" | "cramfs" | "iso9660" | "udf"
        )
    }

    fn filesystem(&self) -> &str {
        if self.device_number.starts_with("0:") {
            &self.source
        } else {
            &self.device_number
        }
    }

    fn shows_whole_filesystem(&self) -> bool {
        self.point == "/" || self.subtree == "/" || self.subvolume.as_ref() == Some(&self.subtree)
    }

    fn pool(&self) -> &str {
        self.source.split('/').next().unwrap_or(&self.source)
    }
}

#[derive(Debug, PartialEq, Eq)]
struct Filesystem {
    id: String,
    name: String,
    point: String,
}

fn local_filesystems(mounts: &[Mount]) -> Vec<Filesystem> {
    let mut by_filesystem: BTreeMap<&str, Vec<&Mount>> = BTreeMap::new();

    for mount in mounts {
        if mount.is_local_disk() && !mount.is_boot() {
            by_filesystem
                .entry(mount.filesystem())
                .or_default()
                .push(mount);
        }
    }

    by_filesystem
        .into_iter()
        .filter_map(|(id, mut mounts)| {
            mounts.sort_by_key(|mount| (!mount.shows_whole_filesystem(), mount.point.len()));

            let best = mounts.first()?;
            let name = if best.shows_whole_filesystem() {
                &best.point
            } else {
                best.source.rsplit('/').next()?
            };

            Some(Filesystem {
                id: id.to_string(),
                name: name.to_string(),
                point: best.point.clone(),
            })
        })
        .collect()
}

struct Pool {
    name: String,
    space: Space,
}

fn parse_pools(output: &str) -> Vec<Pool> {
    output
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            let name = fields.next()?.to_string();
            let used: u64 = fields.next()?.parse().ok()?;
            let free_bytes: u64 = fields.next()?.parse().ok()?;

            Some(Pool {
                name,
                space: Space {
                    total_bytes: used + free_bytes,
                    free_bytes,
                },
            })
        })
        .collect()
}

fn only_boots(pool: &str, mounts: &[Mount]) -> bool {
    let mut mounted = mounts
        .iter()
        .filter(|mount| mount.is_zfs() && mount.pool() == pool)
        .peekable();

    mounted.peek().is_some() && mounted.all(Mount::is_boot)
}

fn has_pools() -> bool {
    std::fs::read_dir(ZFS_POOLS).is_ok_and(|entries| {
        entries
            .flatten()
            .any(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
    })
}

fn list_pools() -> Option<String> {
    let path = match std::env::var("PATH") {
        Ok(path) => format!("{path}:{SYSTEM_TOOLS}"),
        Err(_) => SYSTEM_TOOLS.into(),
    };
    let output = Command::new("zfs")
        .args(["list", "-Hp", "-d", "0", "-o", "name,used,avail"])
        .env("PATH", path)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;

    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

fn mount_holding<'a>(mounts: &'a [Mount], folder: &str) -> Option<&'a Mount> {
    mounts
        .iter()
        .filter(|mount| is_within(folder, &mount.point))
        .max_by_key(|mount| mount.point.len())
}

fn read_mounts() -> Vec<Mount> {
    let mountinfo = std::fs::read("/proc/self/mountinfo").unwrap_or_default();

    parse_mounts(&String::from_utf8_lossy(&mountinfo))
}

const COPY_ON_WRITE: [&str; 3] = ["btrfs", "xfs", "bcachefs"];

pub struct HomeDisk {
    home: PathBuf,
    mounts: Vec<Mount>,
}

impl HomeDisk {
    pub fn read(home: &str) -> HomeDisk {
        HomeDisk {
            home: std::fs::canonicalize(home).unwrap_or_else(|_| home.into()),
            mounts: read_mounts(),
        }
    }

    pub fn holds(&self, folder: &Path) -> bool {
        match (self.mount(&self.home), self.mount(folder)) {
            (Some(home), Some(mount)) if home.is_zfs() && mount.is_zfs() => {
                home.pool() == mount.pool()
            }
            (Some(home), Some(mount)) => home.filesystem() == mount.filesystem(),
            _ => std::fs::metadata(&self.home)
                .and_then(|home| Ok(home.dev() == std::fs::metadata(folder)?.dev()))
                .unwrap_or(false),
        }
    }

    pub fn shares_blocks(&self) -> bool {
        self.mount(&self.home)
            .is_some_and(|mount| COPY_ON_WRITE.contains(&mount.kind.as_str()))
    }

    fn mount(&self, folder: &Path) -> Option<&Mount> {
        mount_holding(&self.mounts, folder.to_str()?)
    }
}

fn disk(name: String, space: Space, holds_home: bool) -> Disk {
    Disk {
        name,
        holds_home,
        total_bytes: space.total_bytes,
        free_bytes: space.free_bytes,
        purgeable_bytes: 0,
    }
}

const STARTUP_VOLUME_SCRIPT: &str = "ObjC.import(\"Foundation\");
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const read = (key) => {
    const value = Ref();
    url.getResourceValueForKeyError(value, key, null);
    return ObjC.unwrap(value[0]);
  };
  return read($.NSURLVolumeAvailableCapacityForImportantUsageKey) + \"\\n\" + read($.NSURLVolumeNameKey);
}";

#[derive(Debug, Default, PartialEq, Eq)]
struct StartupVolume {
    name: Option<String>,
    capacity_after_purging: Option<u64>,
}

fn parse_startup_volume(output: &str) -> StartupVolume {
    let mut lines = output.lines();

    StartupVolume {
        capacity_after_purging: lines.next().and_then(|capacity| capacity.parse().ok()),
        name: lines
            .next()
            .filter(|name| !matches!(*name, "" | "undefined"))
            .map(str::to_string),
    }
}

async fn read_startup_disk() -> Vec<Disk> {
    let home = paths::home();
    let Some(space) = space_at(&home) else {
        return Vec::new();
    };
    let volume = run_tool(
        "osascript",
        &home,
        &["-l", "JavaScript", "-e", STARTUP_VOLUME_SCRIPT, &home],
    )
    .await
    .map(|output| parse_startup_volume(&output))
    .unwrap_or_default();

    vec![Disk {
        name: volume.name.unwrap_or_else(|| "Startup disk".into()),
        holds_home: true,
        total_bytes: space.total_bytes,
        free_bytes: space.free_bytes,
        purgeable_bytes: volume
            .capacity_after_purging
            .map_or(0, |available| available.saturating_sub(space.free_bytes)),
    }]
}

#[derive(Clone, Default)]
pub struct DiskReader {
    unanswered: Arc<Mutex<HashSet<String>>>,
}

impl DiskReader {
    async fn ask<Answer: Send + 'static>(
        &self,
        source: &str,
        read: impl FnOnce() -> Answer + Send + 'static,
    ) -> Option<Answer> {
        if !self.unanswered.lock().unwrap().insert(source.to_string()) {
            return None;
        }

        let (sender, answer) = tokio::sync::oneshot::channel();
        let unanswered = self.unanswered.clone();
        let source = source.to_string();

        std::thread::spawn(move || {
            let answer = read();

            unanswered.lock().unwrap().remove(&source);
            let _ = sender.send(answer);
        });

        tokio::time::timeout(ANSWER_LIMIT, answer).await.ok()?.ok()
    }

    async fn ask_space(&self, source: &str, folder: &str) -> Option<Space> {
        let folder = folder.to_string();

        self.ask(source, move || space_at(&folder)).await?
    }

    async fn read_filesystems(
        &self,
        filesystems: Vec<Filesystem>,
        home: Option<&str>,
    ) -> Vec<Disk> {
        join_all(filesystems.into_iter().map(async |filesystem| {
            let space = self.ask_space(&filesystem.id, &filesystem.point).await?;
            let holds_home = home == Some(&filesystem.id);

            Some(disk(filesystem.name, space, holds_home))
        }))
        .await
        .into_iter()
        .flatten()
        .collect()
    }

    async fn read_linux_disks(&self) -> Vec<Disk> {
        let mounts = read_mounts();
        let home = std::fs::canonicalize(paths::home())
            .map(|home| home.to_string_lossy().into_owned())
            .unwrap_or_else(|_| paths::home());
        let home_mount = mount_holding(&mounts, &home);
        let home_on_zfs = home_mount.is_some_and(Mount::is_zfs);
        let filesystems = local_filesystems(&mounts);
        let no_filesystems = filesystems.is_empty();

        let (mut disks, pools) = tokio::join!(
            self.read_filesystems(filesystems, home_mount.map(Mount::filesystem)),
            async {
                if has_pools() {
                    self.ask("zfs", list_pools).await
                } else {
                    Some(None)
                }
            }
        );

        match pools {
            Some(Some(output)) => disks.extend(
                parse_pools(&output)
                    .into_iter()
                    .filter(|pool| !only_boots(&pool.name, &mounts))
                    .map(|pool| {
                        let holds_home = home_on_zfs
                            && home_mount.is_some_and(|mount| mount.pool() == pool.name);

                        disk(pool.name, pool.space, holds_home)
                    }),
            ),
            Some(None) | None if home_on_zfs || no_filesystems => {
                let name = home_mount.map_or(home.clone(), |mount| mount.point.clone());

                disks.extend(
                    self.ask_space("home", &home)
                        .await
                        .map(|space| disk(name, space, true)),
                );
            }
            Some(None) | None => {}
        }

        disks.sort_by(|a, b| (!a.holds_home, &a.name).cmp(&(!b.holds_home, &b.name)));
        disks
    }

    pub async fn read(&self) -> Vec<Disk> {
        if cfg!(target_os = "macos") {
            read_startup_disk().await
        } else {
            self.read_linux_disks().await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filesystem(id: &str, name: &str, point: &str) -> Filesystem {
        Filesystem {
            id: id.into(),
            name: name.into(),
            point: point.into(),
        }
    }

    #[test]
    fn lists_each_local_disk_once_and_nothing_else() {
        let mounts = parse_mounts(
            "22 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw
23 22 0:20 / /proc rw,nosuid shared:5 - proc proc rw
24 22 8:3 / /boot rw,relatime shared:2 - ext4 /dev/sda3 rw
25 24 8:1 / /boot/efi rw,relatime shared:3 - vfat /dev/sda1 rw
26 22 8:17 / /mnt/fruit\\040crates rw,relatime shared:4 - xfs /dev/sdb1 rw
27 22 8:17 /plums /srv/plums rw,relatime shared:4 - xfs /dev/sdb1 rw
28 22 7:1 / /snap/core/1 ro,nodev shared:6 - squashfs /dev/loop1 ro
29 22 0:55 / /mnt/nas rw,relatime shared:7 - nfs4 nas.example:/orchard rw
30 22 0:60 / /var/lib/docker/overlay2/a/merged rw,relatime shared:8 - overlay overlay rw
31 22 11:0 / /media/disc ro,relatime shared:9 - iso9660 /dev/sr0 ro
32 22 0:62 / /run/user/1000/doc rw,nosuid shared:10 - fuse.portal /dev/fuse rw
",
        );

        assert_eq!(
            local_filesystems(&mounts),
            [
                filesystem("8:17", "/mnt/fruit crates", "/mnt/fruit crates"),
                filesystem("8:2", "/", "/"),
            ]
        );
    }

    #[test]
    fn counts_btrfs_subvolumes_as_one_disk() {
        let mounts = parse_mounts(
            "22 1 0:30 /@ / rw,relatime shared:1 - btrfs /dev/nvme0n1p2 rw,subvol=/@
23 22 0:30 /@home /home rw,relatime shared:2 - btrfs /dev/nvme0n1p2 rw,subvol=/@home
24 22 0:41 /@crates /srv/crates rw,relatime shared:3 - btrfs /dev/mapper/crates rw,subvol=/@crates
",
        );

        assert_eq!(
            local_filesystems(&mounts),
            [
                filesystem("/dev/mapper/crates", "/srv/crates", "/srv/crates"),
                filesystem("/dev/nvme0n1p2", "/", "/"),
            ]
        );
    }

    #[test]
    fn names_a_disk_by_its_device_when_a_container_sees_only_folders_on_it() {
        let mounts = parse_mounts(
            "50 40 0:70 / / rw,relatime - overlay overlay rw
51 50 253:1 /var/lib/docker/containers/c1/hosts /etc/hosts rw,relatime - ext4 /dev/mapper/orchard-root rw
52 50 253:1 /srv/agent /home/kit rw,relatime - ext4 /dev/mapper/orchard-root rw
",
        );

        assert_eq!(
            local_filesystems(&mounts),
            [filesystem("253:1", "orchard-root", "/home/kit")]
        );
        let on_btrfs = parse_mounts(
            "50 40 0:70 / / rw,relatime - overlay overlay rw
51 50 0:30 /@/var/lib/docker/containers/c1/hosts /etc/hosts rw,relatime - btrfs /dev/nvme0n1p2 rw,subvolid=256,subvol=/@
52 50 0:30 /@/srv/agent /home/kit rw,relatime - btrfs /dev/nvme0n1p2 rw,subvolid=256,subvol=/@
",
        );

        assert_eq!(
            local_filesystems(&on_btrfs),
            [filesystem("/dev/nvme0n1p2", "nvme0n1p2", "/home/kit")]
        );
        assert_eq!(
            mount_holding(&mounts, "/home/kit/.config").map(Mount::filesystem),
            Some("253:1")
        );
        assert_eq!(
            mount_holding(&mounts, "/home/kitten").map(|mount| mount.point.as_str()),
            Some("/")
        );
    }

    #[test]
    fn reads_the_usable_space_of_each_pool() {
        let pools: Vec<(String, u64, u64)> =
            parse_pools("crates\t3000\t1000\ncrates-boot\t10\t90\nbroken\t-\t-\n")
                .into_iter()
                .map(|pool| (pool.name, pool.space.total_bytes, pool.space.free_bytes))
                .collect();

        assert_eq!(
            pools,
            [
                ("crates".to_string(), 4000, 1000),
                ("crates-boot".to_string(), 100, 90)
            ]
        );
    }

    #[test]
    fn leaves_out_a_pool_that_only_boots_the_machine() {
        let mounts = parse_mounts(
            "22 1 0:25 / / rw,relatime shared:1 - zfs rpool/ROOT/orchard rw,xattr
23 22 0:26 / /boot rw,relatime shared:2 - zfs bpool/BOOT/orchard rw,xattr
",
        );

        assert!(only_boots("bpool", &mounts));
        assert!(!only_boots("rpool", &mounts));
        assert!(!only_boots("crates", &mounts));
    }

    #[test]
    fn reads_the_startup_volumes_name_and_the_capacity_macos_frees_for_important_use() {
        assert_eq!(
            parse_startup_volume("48079333913\nOrchard HD\n"),
            StartupVolume {
                name: Some("Orchard HD".into()),
                capacity_after_purging: Some(48_079_333_913)
            }
        );
        assert_eq!(
            parse_startup_volume("undefined\nundefined\n"),
            StartupVolume::default()
        );
    }

    #[tokio::test]
    async fn a_disk_that_never_answered_is_left_out_until_it_does() {
        let reader = DiskReader::default();
        let (release, held) = std::sync::mpsc::channel::<()>();

        tokio::select! {
            biased;
            _ = reader.ask("stuck", move || held.recv()) => panic!("a stuck disk answered"),
            _ = std::future::ready(()) => {}
        }

        assert_eq!(reader.ask("stuck", || 1).await, None);
        assert_eq!(reader.ask("healthy", || 1).await, Some(1));

        release.send(()).unwrap();

        while reader.unanswered.lock().unwrap().contains("stuck") {
            std::thread::yield_now();
        }

        assert_eq!(reader.ask("stuck", || 2).await, Some(2));
    }
}
