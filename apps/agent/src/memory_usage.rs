#[cfg(not(target_os = "macos"))]
mod system {
    fn parse_meminfo(info: &str, key: &str) -> Option<u64> {
        info.lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix(':'))?
            .trim()
            .trim_end_matches("kB")
            .trim()
            .parse::<u64>()
            .ok()
            .map(|kilobytes| kilobytes * 1024)
    }

    pub fn parse_reclaimable_zfs_cache(arcstats: &str, mountinfo: &str) -> Option<u64> {
        let meminfo_is_containers_own = mountinfo
            .lines()
            .any(|line| line.split(' ').nth(4) == Some("/proc/meminfo"));

        if meminfo_is_containers_own {
            return None;
        }

        let bytes = |name: &str| -> Option<u64> {
            arcstats.lines().find_map(|line| {
                let mut columns = line.split_whitespace();

                (columns.next() == Some(name)).then(|| columns.nth(1)?.parse().ok())?
            })
        };

        Some(bytes("size")?.saturating_sub(bytes("c_min")?))
    }

    fn read_reclaimable_zfs_cache() -> Option<u64> {
        let arcstats = std::fs::read_to_string("/proc/spl/kstat/zfs/arcstats").ok()?;
        let mountinfo = std::fs::read_to_string("/proc/self/mountinfo").ok()?;

        parse_reclaimable_zfs_cache(&arcstats, &mountinfo)
    }

    pub fn read_total_memory() -> Option<u64> {
        parse_meminfo(&std::fs::read_to_string("/proc/meminfo").ok()?, "MemTotal")
    }

    pub fn read_memory_used() -> Option<u64> {
        let info = std::fs::read_to_string("/proc/meminfo").ok()?;
        let used =
            parse_meminfo(&info, "MemTotal")?.saturating_sub(parse_meminfo(&info, "MemAvailable")?);

        Some(used.saturating_sub(read_reclaimable_zfs_cache().unwrap_or(0)))
    }
}

#[cfg(target_os = "macos")]
mod system {
    use crate::mach_host::mach_host;
    use crate::machine::sysctl_number;

    pub fn read_total_memory() -> Option<u64> {
        sysctl_number("hw.memsize")
    }

    pub fn read_memory_used() -> Option<u64> {
        let mut count = libc::HOST_VM_INFO64_COUNT;

        // SAFETY: the kernel fills at most `count` integers of the zeroed struct.
        let pages = unsafe {
            let mut pages: libc::vm_statistics64 = std::mem::zeroed();
            let result = libc::host_statistics64(
                mach_host(),
                libc::HOST_VM_INFO64,
                (&raw mut pages).cast(),
                &mut count,
            );

            (result == libc::KERN_SUCCESS).then_some(pages)
        }?;
        // SAFETY: `sysconf` only reads its argument.
        let page_bytes = u64::try_from(unsafe { libc::sysconf(libc::_SC_PAGESIZE) }).ok()?;
        let app_memory = pages
            .internal_page_count
            .saturating_sub(pages.purgeable_count);

        Some(
            [app_memory, pages.wire_count, pages.compressor_page_count]
                .into_iter()
                .map(u64::from)
                .sum::<u64>()
                * page_bytes,
        )
    }
}

pub use system::*;

#[cfg(all(test, not(target_os = "macos")))]
mod tests {
    use super::system::parse_reclaimable_zfs_cache;

    #[test]
    fn counts_the_zfs_cache_only_where_memory_figures_are_the_systems() {
        let arcstats = "9 1 0x01 147 39984 4207128744 4166553934\nname                            type data\nhits                            4    81\nc_min                           4    8000\nc_max                           4    250000\nsize                            4    130000\n";
        let system = "24 30 0:22 / /proc rw,nosuid shared:12 - proc proc rw\n";
        let proxmox_container = "24 30 0:22 / /proc rw,nosuid shared:12 - proc proc rw\n120 24 0:50 /proc/meminfo /proc/meminfo rw,nosuid - fuse.lxcfs lxcfs rw\n";

        assert_eq!(
            parse_reclaimable_zfs_cache(arcstats, system),
            Some(130_000 - 8_000)
        );
        assert_eq!(
            parse_reclaimable_zfs_cache(arcstats, proxmox_container),
            None
        );
    }
}
