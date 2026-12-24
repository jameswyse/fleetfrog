use crate::cpu_temperature::read_cpu_celsius;
use crate::cpu_usage::{SystemTicks, read_ticks};
use crate::discovery::root_path;
use crate::disks::DiskReader;
use crate::network_usage::{Interfaces, read_interfaces, speed_between};
use crate::paths;
use crate::process::run_tool;
use crate::processor::processor_name;
use crate::protocol::{
    Cpu, GithubCli, MachineInfo, MachineModel, NetworkSpeed, SystemInfo, SystemUsage, Versions,
};
use crate::time::Utc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const AGENT_VERSION: &str = env!("FLEETFROG_AGENT_VERSION");
const FIRST_SAMPLE: Duration = Duration::from_secs(1);

pub fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

fn is_mac() -> bool {
    cfg!(target_os = "macos")
}

pub fn hostname() -> String {
    let mut buffer = [0u8; 256];

    // SAFETY: `gethostname` writes at most the buffer's length.
    let result = unsafe { libc::gethostname(buffer.as_mut_ptr().cast(), buffer.len()) };

    if result != 0 {
        return "localhost".into();
    }

    let end = buffer
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(buffer.len());

    String::from_utf8_lossy(&buffer[..end]).into_owned()
}

fn read_trimmed(file: &str) -> Option<String> {
    let text = std::fs::read_to_string(file).ok()?;
    let text = text.trim();

    (!text.is_empty()).then(|| text.to_string())
}

/// A `KEY=value` line's value from a shell-style file, such as `/etc/os-release`.
fn assignment(text: &str, key: &str) -> Option<String> {
    text.lines()
        .find_map(|line| line.strip_prefix(key)?.strip_prefix('='))
        .map(|value| value.trim().to_string())
}

/// The name the user gave the machine: systemd's pretty hostname on Linux, the computer name on macOS.
async fn read_pretty_name() -> Option<String> {
    if is_mac() {
        let name = run_tool("scutil", &paths::home(), &["--get", "ComputerName"])
            .await
            .ok()?;

        return Some(name.trim().to_string()).filter(|name| !name.is_empty());
    }

    let value = assignment(
        &std::fs::read_to_string("/etc/machine-info").unwrap_or_default(),
        "PRETTY_HOSTNAME",
    )?;
    let unquoted = value
        .strip_prefix('"')
        .and_then(|inner| inner.strip_suffix('"'))
        .unwrap_or(&value);

    Some(unquoted.to_string()).filter(|name| !name.is_empty())
}

async fn read_github_cli() -> GithubCli {
    match run_tool("gh", &paths::home(), &["api", "user", "--jq", ".login"]).await {
        Ok(login) => GithubCli::Available {
            login: login.trim().to_string(),
        },
        Err(_) => GithubCli::Unavailable {
            reason: "gh is not installed or not signed in".into(),
        },
    }
}

pub async fn read_machine_info() -> MachineInfo {
    MachineInfo {
        hostname: hostname(),
        pretty_name: read_pretty_name().await,
        platform: platform(),
        home_directory: paths::home(),
        agent_version: AGENT_VERSION.to_string(),
        agent_runtime: "rust",
        github_cli: read_github_cli().await,
        system: read_system_info().await,
    }
}

const COMMON_ROOTS: [&str; 5] = ["~/Projects", "~/projects", "~/code", "~/src", "~/dev"];

/// Common development folders that exist here, offered as the first discovery roots.
pub fn suggest_discovery_roots() -> Vec<String> {
    let existing: Vec<String> = COMMON_ROOTS
        .iter()
        .filter(|root| std::fs::metadata(root_path(root)).is_ok())
        .map(|root| root.to_string())
        .collect();

    // Case-insensitive file systems report both spellings of the same folder.
    if existing.iter().any(|root| root == "~/Projects") {
        existing
            .into_iter()
            .filter(|root| root != "~/projects")
            .collect()
    } else {
        existing
    }
}

/// The distribution's own name for itself from `/etc/os-release`, such as "Ubuntu 26.04 LTS".
pub fn parse_os_release(text: &str) -> Option<String> {
    let value = assignment(text, "PRETTY_NAME")?;
    let unquoted = ['"', '\'']
        .iter()
        .find_map(|quote| {
            value
                .strip_prefix(*quote)?
                .strip_suffix(*quote)
                .filter(|_| value.len() >= 2)
        })
        .unwrap_or(&value);

    Some(unquoted.to_string()).filter(|name| !name.is_empty())
}

/// The version number from `git --version`, such as "2.53.0" from "git version 2.53.0".
pub fn parse_git_version(output: &str) -> Option<String> {
    let rest = &output[output.find("git version ")? + "git version ".len()..];
    let version: String = rest
        .chars()
        .take_while(|character| !character.is_whitespace())
        .collect();

    Some(version).filter(|version| !version.is_empty())
}

/// Memory in use from `vm_stat`, counted as Activity Monitor does: app memory (anonymous pages
/// that can't be purged), wired memory and the compressor's pages. File caches don't count.
pub fn parse_vm_stat(output: &str) -> Option<u64> {
    let page_bytes: u64 = {
        let rest = &output[output.find("page size of ")? + "page size of ".len()..];

        rest.split(' ').next()?.parse().ok()?
    };
    let pages = |name: &str| -> Option<u64> {
        output.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;

            (key.trim_matches('"') == name).then(|| value.trim().strip_suffix('.')?.parse().ok())?
        })
    };
    let anonymous = pages("Anonymous pages")?;
    let purgeable = pages("Pages purgeable")?;
    let wired = pages("Pages wired down")?;
    let compressed = pages("Pages occupied by compressor")?;

    Some((anonymous.saturating_sub(purgeable) + wired + compressed) * page_bytes)
}

fn parse_reclaimable_zfs_cache(arcstats: &str, mountinfo: &str) -> Option<u64> {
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

/// The Mac's model from `ioreg`, as About This Mac shows it: "MacBook Pro (13-inch, M1, 2020)"
/// becomes "MacBook Pro" with "13-inch, M1, 2020".
pub fn parse_product_name(output: &str) -> Option<MachineModel> {
    let marker = "\"product-name\" = <\"";
    let rest = &output[output.find(marker)? + marker.len()..];
    let full = rest[..rest.find('"')?].trim();

    if full.is_empty() {
        return None;
    }

    if let Some(open) = full.find(" (")
        && full.ends_with(')')
        && open > 0
    {
        let detail = &full[open + 2..full.len() - 1];

        if !detail.is_empty() {
            return Some(MachineModel {
                name: full[..open].to_string(),
                detail: Some(detail.to_string()),
            });
        }
    }

    Some(MachineModel {
        name: full.to_string(),
        detail: None,
    })
}

pub fn parse_device_tree_model(model: &str) -> Option<MachineModel> {
    let name = model.trim_end_matches('\0').trim();

    (!name.is_empty()).then(|| MachineModel {
        name: name.to_string(),
        detail: None,
    })
}

/// The hypervisor's name from `systemd-detect-virt --vm`, or None on a physical machine.
pub fn parse_hypervisor(output: &str) -> Option<String> {
    let id = output.trim();
    let name = match id {
        "" | "none" => return None,
        "kvm" => "KVM",
        "qemu" => "QEMU",
        "vmware" => "VMware",
        "microsoft" => "Hyper-V",
        "oracle" => "VirtualBox",
        "xen" => "Xen",
        "parallels" => "Parallels",
        "apple" => "Apple Virtualization",
        "bhyve" => "bhyve",
        "amazon" => "Amazon EC2",
        "google" => "Google Compute Engine",
        other => other,
    };

    Some(name.to_string())
}

#[cfg_attr(test, derive(serde::Deserialize))]
pub(crate) enum MachineKind {
    MacMini,
    MacStudio,
    Laptop,
    Desktop,
    Server,
    Cloud,
    Linux,
}

impl MachineKind {
    pub(crate) fn into_str(self) -> &'static str {
        match self {
            Self::MacMini => "mac-mini",
            Self::MacStudio => "mac-studio",
            Self::Laptop => "laptop",
            Self::Desktop => "desktop",
            Self::Server => "server",
            Self::Cloud => "cloud",
            Self::Linux => "linux",
        }
    }
}

/// Apple's marketing names and model identifiers share these prefixes, such as "Mac mini" and
/// "Macmini8,1".
pub fn kind_from_apple_name(name: &str) -> Option<MachineKind> {
    let compact: String = name.to_lowercase().split_whitespace().collect();

    if compact.starts_with("macmini") {
        Some(MachineKind::MacMini)
    } else if compact.starts_with("macstudio") {
        Some(MachineKind::MacStudio)
    } else if compact.starts_with("macbook") {
        Some(MachineKind::Laptop)
    } else if compact.starts_with("imac") || compact.starts_with("macpro") {
        Some(MachineKind::Desktop)
    } else {
        None
    }
}

/// SMBIOS enclosure types. Codes that describe a shape rather than a machine have no kind.
fn chassis_kind(code: &str) -> Option<MachineKind> {
    match code {
        "3" | "4" | "5" | "6" | "7" | "13" | "15" | "16" | "35" => Some(MachineKind::Desktop),
        "8" | "9" | "10" | "14" | "31" | "32" => Some(MachineKind::Laptop),
        "17" | "18" | "19" | "20" | "21" | "22" | "23" | "24" | "28" => Some(MachineKind::Server),
        _ => None,
    }
}

/// Hypervisors and cloud providers that name themselves in the firmware's vendor or product.
/// Hyper-V is matched on its "Virtual Machine" product, not the vendor Surface devices share.
const VIRTUAL_MARKERS: [&str; 18] = [
    "qemu",
    "kvm",
    "bochs",
    "vmware",
    "virtualbox",
    "innotek",
    "xen",
    "parallels",
    "amazon ec2",
    "google compute engine",
    "digitalocean",
    "hetzner",
    "linode",
    "vultr",
    "scaleway",
    "openstack",
    "cloud",
    "virtual machine",
];

/// A Linux machine's kind from its firmware tables. Any virtual machine reads as a cloud VM.
pub fn kind_from_firmware(
    chassis_type: Option<&str>,
    vendor: Option<&str>,
    product: Option<&str>,
) -> Option<MachineKind> {
    let product = product.unwrap_or("");
    let vendor_and_product = format!("{} {product}", vendor.unwrap_or("")).to_lowercase();

    if VIRTUAL_MARKERS
        .iter()
        .any(|marker| vendor_and_product.contains(marker))
    {
        return Some(MachineKind::Cloud);
    }

    // Apple hardware running Linux still reports its Apple product name.
    kind_from_apple_name(product).or_else(|| chassis_kind(chassis_type?))
}

#[cfg(target_os = "macos")]
fn sysctl_string(name: &str) -> Option<String> {
    let name = std::ffi::CString::new(name).ok()?;
    let mut length: libc::size_t = 0;

    // SAFETY: the first call asks for the length, the second fills a buffer of that length.
    unsafe {
        if libc::sysctlbyname(
            name.as_ptr(),
            std::ptr::null_mut(),
            &mut length,
            std::ptr::null_mut(),
            0,
        ) != 0
        {
            return None;
        }

        let mut buffer = vec![0u8; length];

        if libc::sysctlbyname(
            name.as_ptr(),
            buffer.as_mut_ptr().cast(),
            &mut length,
            std::ptr::null_mut(),
            0,
        ) != 0
        {
            return None;
        }

        let end = buffer
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(buffer.len());

        Some(String::from_utf8_lossy(&buffer[..end]).into_owned())
    }
}

#[cfg(not(target_os = "macos"))]
fn sysctl_string(_name: &str) -> Option<String> {
    None
}

#[cfg(not(target_os = "macos"))]
fn sysctl_number<T>(_name: &str) -> Option<T> {
    None
}

#[cfg(target_os = "macos")]
fn sysctl_number<T: Default + Copy>(name: &str) -> Option<T> {
    let name = std::ffi::CString::new(name).ok()?;
    let mut value = T::default();
    let mut length = std::mem::size_of::<T>();

    // SAFETY: the value is written into a variable of the size passed.
    let result = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            (&mut value as *mut T).cast(),
            &mut length,
            std::ptr::null_mut(),
            0,
        )
    };

    (result == 0).then_some(value)
}

async fn read_kind(model: Option<&MachineModel>, hypervisor: Option<&str>) -> Option<MachineKind> {
    if is_mac() {
        // Intel Macs have no marketing name, but their model identifier shares its prefix.
        if let Some(kind) = model.and_then(|model| kind_from_apple_name(&model.name)) {
            return Some(kind);
        }

        return run_tool("sysctl", &paths::home(), &["-n", "hw.model"])
            .await
            .ok()
            .and_then(|model| kind_from_apple_name(&model));
    }

    // WSL names Microsoft in its kernel release, and WSL 2 would otherwise read as a Hyper-V VM.
    if read_trimmed("/proc/sys/kernel/osrelease")
        .is_some_and(|release| release.to_lowercase().contains("microsoft"))
    {
        return Some(MachineKind::Linux);
    }

    if hypervisor.is_some() {
        return Some(MachineKind::Cloud);
    }

    kind_from_firmware(
        read_trimmed("/sys/class/dmi/id/chassis_type").as_deref(),
        read_trimmed("/sys/class/dmi/id/sys_vendor").as_deref(),
        read_trimmed("/sys/class/dmi/id/product_name").as_deref(),
    )
}

async fn read_os_name() -> String {
    if is_mac() {
        let home = paths::home();
        let (name, version) = tokio::join!(
            run_tool("sw_vers", &home, &["-productName"]),
            run_tool("sw_vers", &home, &["-productVersion"])
        );

        return match (name, version) {
            (Ok(name), Ok(version)) => format!("{} {}", name.trim(), version.trim())
                .trim()
                .to_string(),
            _ => "macOS".into(),
        };
    }

    parse_os_release(&std::fs::read_to_string("/etc/os-release").unwrap_or_default())
        .unwrap_or_else(|| "Linux".into())
}

/// Node's name for the processor architecture.
fn architecture() -> String {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        "arm" => "arm",
        "powerpc64" => "ppc64",
        "s390x" => "s390x",
        "riscv64" => "riscv64",
        "loongarch64" => "loong64",
        other => other,
    }
    .to_string()
}

fn cpu_model() -> String {
    let model = if is_mac() {
        sysctl_string("machdep.cpu.brand_string")
    } else {
        std::fs::read_to_string("/proc/cpuinfo")
            .ok()
            .and_then(|info| processor_name(&info))
    };

    model
        .map(|model| model.trim().to_string())
        .filter(|model| !model.is_empty())
        .unwrap_or_else(|| "Unknown".into())
}

/// `/proc/meminfo`'s value for a key, in bytes.
fn meminfo(key: &str) -> Option<u64> {
    let info = std::fs::read_to_string("/proc/meminfo").ok()?;
    let value = info
        .lines()
        .find_map(|line| line.strip_prefix(key)?.strip_prefix(':'))?;

    value
        .trim()
        .trim_end_matches("kB")
        .trim()
        .parse::<u64>()
        .ok()
        .map(|kilobytes| kilobytes * 1024)
}

fn total_memory() -> u64 {
    if is_mac() {
        sysctl_number::<u64>("hw.memsize").unwrap_or(0)
    } else {
        meminfo("MemTotal").unwrap_or(0)
    }
}

fn uptime_seconds() -> f64 {
    if is_mac() {
        let boot = sysctl_number::<libc::timeval>("kern.boottime");

        return boot
            .map(|boot| {
                (Utc::now().millis() as f64 / 1000.0)
                    - boot.tv_sec as f64
                    - boot.tv_usec as f64 / 1e6
            })
            .unwrap_or(0.0);
    }

    read_trimmed("/proc/uptime")
        .and_then(|text| text.split(' ').next()?.parse().ok())
        .unwrap_or(0.0)
}

/// Hardware and software facts, read once per connection.
pub async fn read_system_info() -> SystemInfo {
    let git = run_tool("git", &paths::home(), &["--version"])
        .await
        .ok()
        .and_then(|output| parse_git_version(&output));
    let now = Utc::now();
    // It exits with a failure on a physical machine, which reads as no hypervisor.
    let hypervisor = if is_mac() {
        None
    } else {
        run_tool("systemd-detect-virt", &paths::home(), &["--vm"])
            .await
            .ok()
            .and_then(|output| parse_hypervisor(&output))
    };
    let model = if is_mac() {
        run_tool(
            "ioreg",
            &paths::home(),
            &["-rc", "IOPlatformDevice", "-k", "product-name"],
        )
        .await
        .ok()
        .and_then(|output| parse_product_name(&output))
    } else if hypervisor.is_none() {
        std::fs::read_to_string("/proc/device-tree/model")
            .ok()
            .and_then(|model| parse_device_tree_model(&model))
    } else {
        None
    };

    SystemInfo {
        os: read_os_name().await,
        kind: read_kind(model.as_ref(), hypervisor.as_deref())
            .await
            .map(MachineKind::into_str),
        model,
        hypervisor,
        architecture: architecture(),
        cpu: Cpu {
            model: cpu_model(),
            cores: std::thread::available_parallelism()
                .map(|count| count.get() as u64)
                .unwrap_or(1),
        },
        memory_bytes: total_memory(),
        booted_at: Utc::from_millis(now.millis() - (uptime_seconds().round() as i64) * 1000),
        versions: Versions { git },
    }
}

async fn read_memory_used() -> Option<u64> {
    if is_mac() {
        // Free pages alone are a sliver on macOS, which keeps its caches full.
        return run_tool("vm_stat", &paths::home(), &[])
            .await
            .ok()
            .and_then(|output| parse_vm_stat(&output));
    }

    let used = meminfo("MemTotal")?.saturating_sub(meminfo("MemAvailable")?);

    Some(used.saturating_sub(read_reclaimable_zfs_cache().unwrap_or(0)))
}

fn read_reclaimable_zfs_cache() -> Option<u64> {
    let arcstats = std::fs::read_to_string("/proc/spl/kstat/zfs/arcstats").ok()?;
    let mountinfo = std::fs::read_to_string("/proc/self/mountinfo").ok()?;

    parse_reclaimable_zfs_cache(&arcstats, &mountinfo)
}

struct Counters {
    cpu: Option<SystemTicks>,
    network: Option<Interfaces>,
    read_at: Instant,
}

impl Counters {
    fn read() -> Self {
        Self {
            cpu: read_ticks(),
            network: read_interfaces(),
            read_at: Instant::now(),
        }
    }

    fn cpu_share_since(&self, previous: &Self) -> Option<f64> {
        self.cpu?.busy_share_since(previous.cpu?)
    }

    fn network_speed_since(&self, previous: &Self) -> Option<NetworkSpeed> {
        speed_between(
            previous.network.as_ref()?,
            self.network.as_ref()?,
            self.read_at - previous.read_at,
        )
    }
}

#[derive(Clone, Default)]
pub struct UsageReader {
    last_counters: Arc<Mutex<Option<Counters>>>,
    disks: DiskReader,
}

impl UsageReader {
    async fn read_rates(&self) -> (Option<f64>, Option<NetworkSpeed>) {
        let last = self.last_counters.lock().unwrap().take();
        let previous = match last {
            Some(counters) => counters,
            None => {
                let counters = Counters::read();

                tokio::time::sleep(FIRST_SAMPLE).await;
                counters
            }
        };
        let current = Counters::read();
        let rates = (
            current.cpu_share_since(&previous),
            current.network_speed_since(&previous),
        );

        *self.last_counters.lock().unwrap() = Some(current);
        rates
    }
}

pub async fn read_system_usage(reader: &UsageReader) -> SystemUsage {
    let (cpu_used_share, network_speed) = reader.read_rates().await;
    let mut load = [0f64; 3];

    // SAFETY: `getloadavg` writes at most three samples.
    unsafe {
        libc::getloadavg(load.as_mut_ptr(), 3);
    }

    SystemUsage {
        cpu_used_share,
        disks: reader.disks.read().await,
        memory_used_bytes: read_memory_used().await,
        load_average: load,
        network_speed,
        cpu_celsius: read_cpu_celsius(),
        sampled_at: Utc::now(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_system_tools() {
        assert_eq!(
            parse_os_release("NAME=Ubuntu\nPRETTY_NAME=\"Ubuntu 26.04 LTS\"\n").as_deref(),
            Some("Ubuntu 26.04 LTS")
        );
        assert_eq!(
            parse_git_version("git version 2.53.0\n").as_deref(),
            Some("2.53.0")
        );
        assert_eq!(
            parse_product_name("  \"product-name\" = <\"MacBook Pro (13-inch, M1, 2020)\">"),
            Some(MachineModel {
                name: "MacBook Pro".into(),
                detail: Some("13-inch, M1, 2020".into())
            })
        );
        assert_eq!(
            parse_product_name("\"product-name\" = <\"Mac mini\">"),
            Some(MachineModel {
                name: "Mac mini".into(),
                detail: None
            })
        );
        assert_eq!(
            parse_device_tree_model("Raspberry Pi 4 Model B Rev 1.5\0").map(|model| model.name),
            Some("Raspberry Pi 4 Model B Rev 1.5".into())
        );
        assert_eq!(parse_device_tree_model("\0"), None);
        assert_eq!(parse_hypervisor("kvm\n").as_deref(), Some("KVM"));
        assert_eq!(parse_hypervisor("none"), None);
        assert_eq!(
            kind_from_apple_name("Macmini9,1").map(MachineKind::into_str),
            Some("mac-mini")
        );
        assert_eq!(
            kind_from_firmware(Some("10"), Some("LENOVO"), Some("ThinkPad"))
                .map(MachineKind::into_str),
            Some("laptop")
        );
        assert_eq!(
            kind_from_firmware(Some("1"), Some("QEMU"), Some("Standard PC"))
                .map(MachineKind::into_str),
            Some("cloud")
        );

        let vm_stat = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10.\nAnonymous pages: 100.\nPages purgeable: 10.\nPages wired down: 5.\n\"Pages occupied by compressor\": 3.\n";

        assert_eq!(parse_vm_stat(vm_stat), Some((90 + 5 + 3) * 16384));
    }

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
