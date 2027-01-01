#[cfg(any(target_os = "macos", test))]
pub(crate) mod mac;
mod thin;

use std::collections::{BTreeMap, HashSet};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use futures_util::future::join_all;

use crate::core_protocol::Disk;
use crate::paths;
use crate::silent_drives::ask;
#[cfg(target_os = "macos")]
use crate::startup_volume::read_startup_volume;

const ZFS_POOLS: &str = "/proc/spl/kstat/zfs";
const SYSTEM_TOOLS: &str = "/usr/local/sbin:/usr/sbin:/sbin";

struct Space {
    total_bytes: u64,
    free_bytes: u64,
}

pub(crate) fn free_bytes_at(folder: &Path) -> Option<u64> {
    space_at(folder.to_str()?).map(|space| space.free_bytes)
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
pub(crate) struct Mount {
    #[cfg(not(target_os = "macos"))]
    pub id: String,
    #[cfg(not(target_os = "macos"))]
    pub parent: String,
    device_number: String,
    pub subtree: String,
    pub point: String,
    pub kind: String,
    pub source: String,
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
        #[cfg(not(target_os = "macos"))]
        id: mount[0].to_string(),
        #[cfg(not(target_os = "macos"))]
        parent: mount[1].to_string(),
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

pub(crate) fn parse_mounts(mountinfo: &str) -> Vec<Mount> {
    mountinfo.lines().filter_map(parse_mount).collect()
}

#[cfg(target_os = "linux")]
pub(crate) fn checkout_aliases(path: &Path) -> Option<impl Fn(&str) -> Option<String>> {
    let mounts = std::fs::read("/proc/self/mountinfo").ok()?;
    checkout_aliases_in(path, &String::from_utf8_lossy(&mounts))
}

#[cfg(target_os = "linux")]
fn checkout_aliases_in(
    path: &Path,
    mounts: &str,
) -> Option<impl Fn(&str) -> Option<String> + use<>> {
    let owner = parse_mounts(mounts)
        .into_iter()
        .filter(|mount| path.starts_with(&mount.point))
        .max_by_key(|mount| mount.point.len())?;
    let checkout = Path::new(&owner.subtree).join(path.strip_prefix(&owner.point).ok()?);
    let path = path.to_owned();
    Some(move |table: &str| {
        table.lines().find_map(|line| {
            let mut fields = line.split(' ');
            if fields.nth(2) != Some(owner.device_number.as_str()) {
                return None;
            }
            let root = fields.next()?;
            let point = fields.next()?;
            let options = fields.next()?;
            if !options.split(',').any(|option| option == "rw") {
                return None;
            }
            let root = unescape(root);
            let point = unescape(point);
            if root == owner.subtree && point == owner.point {
                return None;
            }
            if matches!(point.as_str(), "/home" | "/tmp" | "/var/tmp")
                && let Ok(relative) = checkout.strip_prefix(&root)
                && !relative.as_os_str().is_empty()
                && Path::new(&point).join(relative) == path
            {
                return None;
            }
            (checkout.starts_with(&root) || Path::new(&root).starts_with(&checkout))
                .then_some(point)
        })
    })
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

#[derive(Clone, Debug, PartialEq, Eq)]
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
                    total_bytes: used.saturating_add(free_bytes),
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

fn list_storage(tool: &str, args: &[&str]) -> Option<String> {
    let path = match std::env::var("PATH") {
        Ok(path) => format!("{path}:{SYSTEM_TOOLS}"),
        Err(_) => SYSTEM_TOOLS.into(),
    };
    let output = Command::new(tool)
        .args(args)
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

#[cfg(not(target_os = "macos"))]
const REMOTE: [&str; 9] = [
    "9p",
    "afs",
    "ceph",
    "cifs",
    "fuse",
    "glusterfs",
    "lustre",
    "nfs",
    "smb",
];
#[cfg(target_os = "macos")]
const MAC_DATA_VOLUME: &str = "/System/Volumes/Data";

const COPY_ON_WRITE: [&str; 4] = ["btrfs", "xfs", "bcachefs", "zfs"];

pub struct HomeDisk {
    pub home: PathBuf,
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

    #[cfg(not(target_os = "macos"))]
    pub fn may_walk_home(&self) -> bool {
        self.mount(&self.home)
            .is_some_and(|mount| !REMOTE.iter().any(|remote| mount.kind.starts_with(remote)))
    }

    #[cfg(target_os = "macos")]
    pub fn may_walk_home(&self) -> bool {
        self.holds(Path::new(MAC_DATA_VOLUME)) && mac::mounted_volumes().is_some()
    }

    #[cfg(not(target_os = "macos"))]
    pub fn mount_points(&self) -> HashSet<PathBuf> {
        self.mounts
            .iter()
            .map(|mount| PathBuf::from(&mount.point))
            .collect()
    }

    #[cfg(target_os = "macos")]
    pub fn mount_points(&self) -> HashSet<PathBuf> {
        mac::mounted_volumes()
            .unwrap_or_default()
            .into_iter()
            .map(|volume| volume.point.into())
            .collect()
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
        thin_pool: None,
        total_bytes: space.total_bytes,
        free_bytes: space.free_bytes,
        purgeable_bytes: 0,
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct StartupVolume {
    pub name: Option<String>,
    pub capacity_after_purging: Option<u64>,
}

#[cfg(not(target_os = "macos"))]
fn read_startup_volume(_home: &str) -> StartupVolume {
    StartupVolume::default()
}

async fn ask_space(source: &str, folder: &str) -> Option<Space> {
    let folder = folder.to_string();

    ask(source, move || space_at(&folder)).await.ok()?
}

async fn read_filesystems(filesystems: Vec<Filesystem>, home: Option<&str>) -> Vec<Disk> {
    join_all(filesystems.into_iter().map(async |filesystem| {
        let space = ask_space(&filesystem.id, &filesystem.point).await?;
        let holds_home = home == Some(&filesystem.id);

        Some(disk(filesystem.name, space, holds_home))
    }))
    .await
    .into_iter()
    .flatten()
    .collect()
}

async fn read_linux_disks(
    HomeDisk { home, mounts }: &HomeDisk,
    aggregate_thin_pools: bool,
) -> Vec<Disk> {
    let home = home.to_string_lossy().into_owned();
    let home_mount = mount_holding(mounts, &home);
    let home_on_zfs = home_mount.is_some_and(Mount::is_zfs);
    let mut filesystems = local_filesystems(mounts);
    let no_filesystems = filesystems.is_empty();

    let (mut disks, pools) = tokio::join!(
        async {
            let home = home_mount.map(Mount::filesystem);
            let pools = if aggregate_thin_pools {
                thin::disks(&mut filesystems, home).await
            } else {
                Vec::new()
            };
            thin::combine(pools, read_filesystems(filesystems, home).await)
        },
        async {
            if has_pools() {
                ask("zfs", || {
                    list_storage("zfs", &["list", "-Hp", "-d", "0", "-o", "name,used,avail"])
                })
                .await
                .ok()
                .flatten()
            } else {
                None
            }
        }
    );

    match pools {
        Some(output) => disks.extend(
            parse_pools(&output)
                .into_iter()
                .filter(|pool| !only_boots(&pool.name, mounts))
                .map(|pool| {
                    let holds_home =
                        home_on_zfs && home_mount.is_some_and(|mount| mount.pool() == pool.name);

                    disk(pool.name, pool.space, holds_home)
                }),
        ),
        None if home_on_zfs || no_filesystems => {
            let name = home_mount.map_or(home.clone(), |mount| mount.point.clone());

            disks.extend(
                ask_space("home", &home)
                    .await
                    .map(|space| disk(name, space, true)),
            );
        }
        None => {}
    }

    disks.sort_by(|a, b| (!a.holds_home, &a.name).cmp(&(!b.holds_home, &b.name)));
    disks
}

pub async fn read_mac_home() -> Vec<Disk> {
    let home = paths::home();
    let volume_folder = home.clone();
    let (space, volume) = tokio::join!(
        ask_space("startup disk", &home),
        ask("startup volume", move || read_startup_volume(
            &volume_folder
        )),
    );
    let volume = volume.unwrap_or_default();

    let mut disks = Vec::new();
    if let Some(space) = space {
        disks.push(Disk {
            name: volume.name.unwrap_or_else(|| "Startup disk".into()),
            holds_home: true,
            thin_pool: None,
            total_bytes: space.total_bytes,
            free_bytes: space.free_bytes,
            purgeable_bytes: volume
                .capacity_after_purging
                .map_or(0, |available| available.saturating_sub(space.free_bytes)),
        });
    }
    disks
}

pub async fn read_disks() -> Vec<Disk> {
    #[cfg(target_os = "macos")]
    {
        let (mut disks, attached) =
            tokio::join!(read_mac_home(), mac::read_attached(paths::home()));
        disks.extend(attached);
        disks
    }
    #[cfg(not(target_os = "macos"))]
    read_linux_disks(&HomeDisk::read(&paths::home()), true).await
}

pub async fn read_disks_with(home: &HomeDisk) -> Vec<Disk> {
    if cfg!(target_os = "macos") {
        read_mac_home().await
    } else {
        read_linux_disks(home, false).await
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn local_cache(path: &Path) -> bool {
    let mounts = read_mounts();
    path.to_str()
        .and_then(|name| mount_holding(&mounts, name))
        .is_some_and(|mount| mount.is_local_disk() || mount.is_zfs())
        && !mounts
            .iter()
            .any(|mount| Path::new(&mount.point).starts_with(path))
}

#[cfg(target_os = "macos")]
pub(crate) fn local_cache(path: &Path) -> bool {
    mac::mounted_volumes().is_some_and(|mounts| {
        mounts
            .iter()
            .filter(|volume| path.starts_with(&volume.point))
            .max_by_key(|volume| volume.point.len())
            .is_some_and(|volume| volume.source.starts_with("/dev/disk"))
            && !mounts
                .iter()
                .any(|volume| Path::new(&volume.point).starts_with(path))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn snap_hostfs_exposes_the_worktree_even_with_a_same_path_home_mount() {
        let aliases = checkout_aliases_in(
            Path::new("/home/sam/projects/tree"),
            "22 1 8:2 / / rw - ext4 /dev/sda2 rw",
        )
        .unwrap();
        let mounts = "30 1 8:2 /home /home rw - ext4 /dev/sda2 rw
31 1 8:2 / /var/lib/snapd/hostfs rw - ext4 /dev/sda2 rw";
        assert_eq!(aliases(mounts).as_deref(), Some("/var/lib/snapd/hostfs"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn same_path_home_mounts_keep_the_normal_checkout_path_but_project_aliases_do_not() {
        let aliases = checkout_aliases_in(
            Path::new("/home/sam/projects/tree"),
            "22 1 8:2 /@ / rw - btrfs /dev/sda2 rw",
        )
        .unwrap();
        assert_eq!(
            aliases("30 1 8:2 /@/home /home rw - btrfs /dev/sda2 rw"),
            None
        );
        assert_eq!(
            aliases("34 1 8:2 /@/home/sam/projects /home/sam/projects rw - btrfs /dev/sda2 rw")
                .as_deref(),
            Some("/home/sam/projects")
        );
        assert_eq!(
            aliases("35 1 8:2 /@/home/sam /home/sam rw - btrfs /dev/sda2 rw").as_deref(),
            Some("/home/sam")
        );
        assert_eq!(
            aliases("31 1 8:2 /@/home/sam/projects /workspace rw - btrfs /dev/sda2 rw").as_deref(),
            Some("/workspace")
        );
        assert_eq!(
            aliases("32 1 8:2 /@/home/sam/projects/tree /src rw - btrfs /dev/sda2 rw").as_deref(),
            Some("/src")
        );
        assert_eq!(
            aliases("33 1 8:2 /@/home/sam/projects/tree/src /src rw - btrfs /dev/sda2 rw")
                .as_deref(),
            Some("/src")
        );
    }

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
    fn zfs_can_share_file_blocks() {
        let disk = HomeDisk {
            home: "/home/plum".into(),
            mounts: parse_mounts(
                "22 1 0:25 / / rw,relatime shared:1 - zfs rpool/ROOT/orchard rw,xattr\n",
            ),
        };
        assert!(disk.shares_blocks());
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
}
