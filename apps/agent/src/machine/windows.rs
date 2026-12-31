use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Power::{
    POWER_PLATFORM_ROLE_V2, PlatformRoleDesktop, PlatformRoleEnterpriseServer, PlatformRoleMobile,
    PlatformRolePerformanceServer, PlatformRoleSOHOServer, PlatformRoleSlate,
    PlatformRoleWorkstation, PowerDeterminePlatformRoleEx,
};
use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
use windows_sys::Win32::System::SystemInformation::{
    ComputerNamePhysicalDnsHostname, GetComputerNameExW, GetTickCount64,
};

use crate::core_protocol::{Cpu, GithubCli, MachineInfo, MachineModel, SystemInfo, Versions};
use crate::features::updates_itself;
use crate::memory_usage::read_total_memory;
use crate::paths;
use crate::time::Utc;
use crate::version::{AGENT_COMMIT, AGENT_VERSION, architecture};
use crate::windows_text::{narrow, wide};

const WINDOWS: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
const FIRMWARE: &str = r"HARDWARE\DESCRIPTION\System\BIOS";
const FIRST_PROCESSOR: &str = r"HARDWARE\DESCRIPTION\System\CentralProcessor\0";
const FIRST_WINDOWS_11_BUILD: u32 = 22000;

const HYPERVISORS: [(&str, &str); 9] = [
    ("qemu", "QEMU"),
    ("vmware", "VMware"),
    ("virtualbox", "VirtualBox"),
    ("innotek", "VirtualBox"),
    ("parallels", "Parallels"),
    ("xen", "Xen"),
    ("amazon ec2", "Amazon EC2"),
    ("google compute engine", "Google Compute Engine"),
    ("virtual machine", "Hyper-V"),
];

const UNNAMED_PRODUCTS: [&str; 5] = [
    "system product name",
    "to be filled by o.e.m.",
    "default string",
    "none",
    "unknown",
];

fn registry_text(key: &str, value: &str) -> Option<String> {
    let mut text = [0u16; 512];
    let mut bytes = size_of_val(&text) as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            wide(key).as_ptr(),
            wide(value).as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            text.as_mut_ptr().cast(),
            &mut bytes,
        )
    };

    if result != ERROR_SUCCESS {
        return None;
    }

    Some(narrow(&text).trim().to_string()).filter(|text| !text.is_empty())
}

pub async fn read_pretty_name() -> Option<String> {
    None
}

pub fn hostname() -> String {
    let mut name = [0u16; 256];
    let mut length = name.len() as u32;
    let read = unsafe {
        GetComputerNameExW(
            ComputerNamePhysicalDnsHostname,
            name.as_mut_ptr(),
            &mut length,
        )
    };

    if read == 0 {
        return paths::env("COMPUTERNAME").unwrap_or_else(|| "localhost".into());
    }

    narrow(&name)
}

fn windows_name(product: &str, release: Option<&str>, build: Option<u32>) -> String {
    let product = if build.is_some_and(|build| build >= FIRST_WINDOWS_11_BUILD) {
        product.replacen("Windows 10", "Windows 11", 1)
    } else {
        product.to_string()
    };

    match release {
        Some(release) => format!("{product} {release}"),
        None => product,
    }
}

fn hypervisor_named_by(vendor: &str, product: &str) -> Option<&'static str> {
    let firmware = format!("{vendor} {product}").to_lowercase();

    HYPERVISORS
        .iter()
        .find(|(marker, _)| firmware.contains(marker))
        .map(|(_, name)| *name)
}

fn physical_kind() -> Option<&'static str> {
    let role = unsafe { PowerDeterminePlatformRoleEx(POWER_PLATFORM_ROLE_V2) };

    if [PlatformRoleDesktop, PlatformRoleWorkstation].contains(&role) {
        Some("desktop")
    } else if [PlatformRoleMobile, PlatformRoleSlate].contains(&role) {
        Some("laptop")
    } else if [
        PlatformRoleEnterpriseServer,
        PlatformRoleSOHOServer,
        PlatformRolePerformanceServer,
    ]
    .contains(&role)
    {
        Some("server")
    } else {
        None
    }
}

fn read_system_info() -> SystemInfo {
    let vendor = registry_text(FIRMWARE, "SystemManufacturer").unwrap_or_default();
    let product = registry_text(FIRMWARE, "SystemProductName").unwrap_or_default();
    let hypervisor = hypervisor_named_by(&vendor, &product);
    let uptime = unsafe { GetTickCount64() } as i64;

    SystemInfo {
        os: windows_name(
            &registry_text(WINDOWS, "ProductName").unwrap_or_else(|| "Windows".into()),
            registry_text(WINDOWS, "DisplayVersion").as_deref(),
            registry_text(WINDOWS, "CurrentBuildNumber").and_then(|build| build.parse().ok()),
        ),
        kind: hypervisor.map_or_else(physical_kind, |_| Some("cloud")),
        model: Some(product)
            .filter(|product| {
                hypervisor.is_none()
                    && !product.is_empty()
                    && !UNNAMED_PRODUCTS.contains(&product.to_lowercase().as_str())
            })
            .map(|name| MachineModel { name, detail: None }),
        hypervisor: hypervisor.map(String::from),
        architecture: architecture(),
        cpu: Cpu {
            model: registry_text(FIRST_PROCESSOR, "ProcessorNameString")
                .unwrap_or_else(|| "Unknown".into()),
            cores: std::thread::available_parallelism().map_or(1, |count| count.get() as u64),
        },
        memory_bytes: read_total_memory().unwrap_or(0),
        booted_at: Utc::from_millis((Utc::now().millis() - uptime) / 1000 * 1000),
        versions: Versions {
            git: None,
            nodejs: None,
            pnpm: None,
            docker: None,
        },
    }
}

pub async fn read_machine_info() -> MachineInfo {
    MachineInfo {
        supports: Some(updates_itself().then_some("updates").into_iter().collect()),
        hostname: hostname(),
        pretty_name: None,
        platform: "windows",
        home_directory: paths::home(),
        agent_version: AGENT_VERSION.to_string(),
        agent_commit: AGENT_COMMIT,
        agent_runtime: "rust",
        github_cli: GithubCli::Unavailable {
            reason: "This agent doesn't use the GitHub CLI".into(),
        },
        system: read_system_info(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_windows_11_which_still_calls_itself_windows_10() {
        assert_eq!(
            windows_name("Windows 10 Pro", Some("25H2"), Some(26200)),
            "Windows 11 Pro 25H2"
        );
        assert_eq!(
            windows_name("Windows 10 Pro", Some("22H2"), Some(19045)),
            "Windows 10 Pro 22H2"
        );
        assert_eq!(windows_name("Windows", None, None), "Windows");
    }

    #[test]
    fn tells_hyper_v_from_a_microsoft_laptop() {
        assert_eq!(
            hypervisor_named_by("Microsoft Corporation", "Virtual Machine"),
            Some("Hyper-V")
        );
        assert_eq!(
            hypervisor_named_by("Microsoft Corporation", "Surface Laptop"),
            None
        );
    }

    #[tokio::test]
    async fn describes_this_machine() {
        let info = read_machine_info().await;

        assert!(info.system.os.starts_with("Windows"), "{info:?}");
        assert!(!info.hostname.is_empty());
        assert!(info.system.memory_bytes > 0);
        assert_ne!(info.system.cpu.model, "Unknown");
        assert!(info.system.booted_at.millis() < Utc::now().millis());
    }
}
