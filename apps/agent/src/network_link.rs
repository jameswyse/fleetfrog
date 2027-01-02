use crate::core_protocol::{LinkType, NetworkLink};

const BITS_PER_MEGABIT: u64 = 1_000_000;
const FASTEST_MEGABITS: u64 = 1_000_000;

fn megabits_to_bits(megabits: u64) -> Option<u64> {
    (1..=FASTEST_MEGABITS)
        .contains(&megabits)
        .then(|| megabits * BITS_PER_MEGABIT)
}

#[cfg(target_os = "linux")]
mod system {
    use std::path::Path;

    use super::{LinkType, NetworkLink, megabits_to_bits};
    use crate::network_usage::default_route_interface;

    const ETHERNET: &str = "1";
    const NO_HARDWARE_ADDRESS: &str = "65534";
    const PARAVIRTUAL_BUSES: [&str; 3] = ["virtio", "vmbus", "xen"];
    const DEEPEST_STACK: usize = 4;

    fn read_trimmed(path: &Path) -> Option<String> {
        Some(std::fs::read_to_string(path).ok()?.trim().to_string())
    }

    fn device_type(interface: &Path) -> Option<String> {
        read_trimmed(&interface.join("uevent"))?
            .lines()
            .find_map(|line| line.strip_prefix("DEVTYPE="))
            .map(str::to_string)
    }

    fn bits_per_second(interface: &Path) -> Option<u64> {
        megabits_to_bits(read_trimmed(&interface.join("speed"))?.parse().ok()?)
    }

    fn bus(interface: &Path) -> Option<String> {
        std::fs::read_link(interface.join("device/subsystem"))
            .ok()?
            .file_name()?
            .to_str()
            .map(str::to_string)
    }

    fn lower_interfaces(interface: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(interface)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                entry
                    .file_name()
                    .to_str()?
                    .strip_prefix("lower_")
                    .map(str::to_string)
            })
            .collect();

        names.sort();
        names
    }

    fn is_unplugged(interface: &Path) -> bool {
        read_trimmed(&interface.join("operstate")).as_deref() == Some("down")
    }

    fn uplink(
        folder: &Path,
        lowers: &[String],
        virtual_machine: bool,
        depth: usize,
    ) -> Option<NetworkLink> {
        let links: Vec<NetworkLink> = lowers
            .iter()
            .filter(|name| !is_unplugged(&folder.join(name)))
            .filter_map(|name| link_of(folder, name, virtual_machine, depth + 1))
            .collect();

        links
            .iter()
            .find(|link| {
                matches!(
                    link.link_type,
                    LinkType::Ethernet | LinkType::Wifi | LinkType::Cellular
                )
            })
            .copied()
            .or_else(|| (!links.is_empty()).then(|| NetworkLink::of(LinkType::Virtual)))
    }

    fn link_of(
        folder: &Path,
        name: &str,
        virtual_machine: bool,
        depth: usize,
    ) -> Option<NetworkLink> {
        if depth > DEEPEST_STACK {
            return None;
        }

        let interface = folder.join(name);
        let device_type = device_type(&interface);
        let hardware_type = read_trimmed(&interface.join("type"))?;

        if interface.join("wireless").exists()
            || interface.join("phy80211").exists()
            || device_type.as_deref() == Some("wlan")
        {
            return Some(NetworkLink::of(LinkType::Wifi));
        }

        if device_type.as_deref() == Some("wwan") {
            return Some(NetworkLink::of(LinkType::Cellular));
        }

        if interface.join("tun_flags").exists() || hardware_type == NO_HARDWARE_ADDRESS {
            return Some(NetworkLink::of(LinkType::Vpn));
        }

        if hardware_type != ETHERNET {
            return None;
        }

        if interface.join("device").exists() {
            let paravirtual =
                bus(&interface).is_some_and(|bus| PARAVIRTUAL_BUSES.contains(&bus.as_str()));

            return Some(if virtual_machine || paravirtual {
                NetworkLink::of(LinkType::Virtual)
            } else {
                NetworkLink {
                    link_type: LinkType::Ethernet,
                    bits_per_second: bits_per_second(&interface),
                }
            });
        }

        let lowers = lower_interfaces(&interface);

        if lowers.is_empty() {
            return Some(NetworkLink::of(LinkType::Virtual));
        }

        let link = uplink(folder, &lowers, virtual_machine, depth)?;

        Some(
            if device_type.as_deref() == Some("bond") && link.link_type == LinkType::Ethernet {
                NetworkLink {
                    bits_per_second: bits_per_second(&interface),
                    ..link
                }
            } else {
                link
            },
        )
    }

    pub fn link_in(folder: &Path, routes: &str, virtual_machine: bool) -> Option<NetworkLink> {
        link_of(folder, default_route_interface(routes)?, virtual_machine, 0)
    }

    pub async fn read_link(virtual_machine: bool) -> Option<NetworkLink> {
        link_in(
            Path::new("/sys/class/net"),
            &std::fs::read_to_string("/proc/net/route").ok()?,
            virtual_machine,
        )
    }
}

#[cfg(any(target_os = "macos", test))]
mod mac_tools {
    use super::{LinkType, NetworkLink};

    const TUNNELS: [&str; 4] = ["utun", "ipsec", "tun", "tap"];

    fn is_numbered(name: &str, prefix: &str) -> bool {
        name.strip_prefix(prefix)
            .is_some_and(|unit| !unit.is_empty() && unit.bytes().all(|byte| byte.is_ascii_digit()))
    }

    pub fn default_route_interface(route: &str) -> Option<&str> {
        route
            .lines()
            .find_map(|line| line.trim().strip_prefix("interface:"))
            .map(str::trim)
            .filter(|name| !name.is_empty())
    }

    fn hardware_port<'a>(ports: &'a str, interface: &str) -> Option<&'a str> {
        let mut port = None;

        ports.lines().find_map(|line| {
            if let Some(name) = line.strip_prefix("Hardware Port:") {
                port = Some(name.trim());
            }

            (line.strip_prefix("Device:")?.trim() == interface)
                .then_some(port)
                .flatten()
        })
    }

    pub fn is_tunnel(interface: &str) -> bool {
        TUNNELS.iter().any(|prefix| is_numbered(interface, prefix))
    }

    pub fn link_type(ports: &str, interface: &str, virtual_machine: bool) -> Option<LinkType> {
        let port = hardware_port(ports, interface)?;

        if port == "Wi-Fi" || port == "AirPort" {
            Some(LinkType::Wifi)
        } else if port.starts_with("iPhone") || port.starts_with("iPad") {
            Some(LinkType::Cellular)
        } else if !is_numbered(interface, "en") {
            None
        } else if virtual_machine {
            Some(LinkType::Virtual)
        } else {
            Some(LinkType::Ethernet)
        }
    }

    pub fn media_megabits(ifconfig: &str) -> Option<u64> {
        let media = ifconfig
            .lines()
            .find_map(|line| line.trim().strip_prefix("media:"))?;
        let active = media
            .split_once('(')
            .map_or(media, |(_, active)| active)
            .trim_start();
        let digits = active.bytes().take_while(u8::is_ascii_digit).count();
        let speed: u64 = active[..digits].parse().ok()?;

        if active[digits..].starts_with(['G', 'g']) {
            speed.checked_mul(1000)
        } else {
            Some(speed)
        }
    }

    pub fn link(link_type: LinkType, megabits: Option<u64>) -> NetworkLink {
        NetworkLink {
            link_type,
            bits_per_second: megabits
                .filter(|_| link_type == LinkType::Ethernet)
                .and_then(super::megabits_to_bits),
        }
    }
}

#[cfg(target_os = "macos")]
mod system {
    use std::ffi::CString;
    use std::time::Duration;

    use super::mac_tools::{default_route_interface, is_tunnel, link, link_type, media_megabits};
    use super::{BITS_PER_MEGABIT, LinkType, NetworkLink};
    use crate::process::run_tool;

    const MOST_THE_KERNEL_REPORTS: u64 = u32::MAX as u64 / BITS_PER_MEGABIT;

    const LONGEST_WAIT: Duration = Duration::from_secs(5);

    async fn output_of(tool: &str, arguments: &[&str]) -> Option<String> {
        tokio::time::timeout(LONGEST_WAIT, run_tool(tool, "/", arguments))
            .await
            .ok()?
            .ok()
    }

    fn runs_in_virtual_machine() -> bool {
        let mut present: libc::c_int = 0;
        let mut size = size_of::<libc::c_int>();

        let result = unsafe {
            libc::sysctlbyname(
                c"kern.hv_vmm_present".as_ptr(),
                (&raw mut present).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };

        result == 0 && present != 0
    }

    async fn megabits(interface: &str) -> Option<u64> {
        let reported = kernel_megabits(interface)?;

        if reported < MOST_THE_KERNEL_REPORTS {
            return Some(reported);
        }

        let media = output_of("/sbin/ifconfig", &[interface]).await;

        Some(
            media
                .as_deref()
                .and_then(media_megabits)
                .unwrap_or(reported),
        )
    }

    fn kernel_megabits(interface: &str) -> Option<u64> {
        let name = CString::new(interface).ok()?;
        let index = unsafe { libc::if_nametoindex(name.as_ptr()) };

        if index == 0 {
            return None;
        }

        let mut path = [
            libc::CTL_NET,
            libc::PF_LINK,
            libc::NETLINK_GENERIC,
            libc::IFMIB_IFDATA,
            index as libc::c_int,
            libc::IFDATA_GENERAL,
        ];
        let mut size = size_of::<libc::ifmibdata>();

        let baud_rate = unsafe {
            let mut data: libc::ifmibdata = std::mem::zeroed();
            let result = libc::sysctl(
                path.as_mut_ptr(),
                path.len() as libc::c_uint,
                (&raw mut data).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            );

            if result != 0 {
                return None;
            }

            data.ifmd_data.ifi_baudrate
        };

        Some(baud_rate / BITS_PER_MEGABIT)
    }

    pub async fn read_link(_virtual_machine: bool) -> Option<NetworkLink> {
        let route = output_of("/sbin/route", &["-n", "get", "default"]).await?;
        let interface = default_route_interface(&route)?;

        if is_tunnel(interface) {
            return Some(NetworkLink::of(LinkType::Vpn));
        }

        let ports = output_of("/usr/sbin/networksetup", &["-listallhardwareports"]).await?;
        let link_type = link_type(&ports, interface, runs_in_virtual_machine())?;

        Some(link(link_type, megabits(interface).await))
    }
}

#[cfg(windows)]
mod system {
    use windows_sys::Win32::Foundation::NO_ERROR;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        FreeMibTable, GetIfEntry2, GetIpForwardTable2, GetIpInterfaceEntry,
        IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211, IF_TYPE_PROP_VIRTUAL, IF_TYPE_TUNNEL,
        IF_TYPE_WWANPP, IF_TYPE_WWANPP2, MIB_IF_ROW2, MIB_IPFORWARD_ROW2, MIB_IPFORWARD_TABLE2,
        MIB_IPINTERFACE_ROW,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::{IfOperStatusUp, NET_LUID_LH};
    use windows_sys::Win32::Networking::WinSock::AF_INET;

    use super::{BITS_PER_MEGABIT, LinkType, NetworkLink, megabits_to_bits};

    const HARDWARE_INTERFACE: u8 = 1;

    fn route_cost(route: &MIB_IPFORWARD_ROW2) -> Option<u64> {
        let mut interface = MIB_IPINTERFACE_ROW {
            Family: unsafe { route.DestinationPrefix.Prefix.si_family },
            InterfaceLuid: route.InterfaceLuid,
            ..Default::default()
        };

        (unsafe { GetIpInterfaceEntry(&mut interface) } == NO_ERROR)
            .then(|| u64::from(route.Metric) + u64::from(interface.Metric))
    }

    fn interface_of(luid: NET_LUID_LH) -> Option<MIB_IF_ROW2> {
        let mut interface = MIB_IF_ROW2 {
            InterfaceLuid: luid,
            ..Default::default()
        };

        (unsafe { GetIfEntry2(&mut interface) } == NO_ERROR).then_some(interface)
    }

    fn default_route_interface() -> Option<MIB_IF_ROW2> {
        let mut table: *mut MIB_IPFORWARD_TABLE2 = std::ptr::null_mut();

        if unsafe { GetIpForwardTable2(AF_INET, &mut table) } != NO_ERROR {
            return None;
        }

        let routes = unsafe {
            std::slice::from_raw_parts(
                (&raw const (*table).Table).cast::<MIB_IPFORWARD_ROW2>(),
                (*table).NumEntries as usize,
            )
        };
        let interface = routes
            .iter()
            .filter(|route| route.DestinationPrefix.PrefixLength == 0)
            .filter_map(|route| {
                let interface = interface_of(route.InterfaceLuid)?;

                (interface.OperStatus == IfOperStatusUp).then_some((route_cost(route)?, interface))
            })
            .min_by_key(|(cost, _)| *cost)
            .map(|(_, interface)| interface);

        unsafe { FreeMibTable(table.cast()) };
        interface
    }

    pub fn link_of(
        interface_type: u32,
        hardware: bool,
        bits_per_second: u64,
        virtual_machine: bool,
    ) -> Option<NetworkLink> {
        match interface_type {
            IF_TYPE_IEEE80211 => Some(NetworkLink::of(LinkType::Wifi)),
            IF_TYPE_WWANPP | IF_TYPE_WWANPP2 => Some(NetworkLink::of(LinkType::Cellular)),
            IF_TYPE_TUNNEL | IF_TYPE_PROP_VIRTUAL => Some(NetworkLink::of(LinkType::Vpn)),
            IF_TYPE_ETHERNET_CSMACD if hardware && virtual_machine => {
                Some(NetworkLink::of(LinkType::Virtual))
            }
            IF_TYPE_ETHERNET_CSMACD if hardware => Some(NetworkLink {
                link_type: LinkType::Ethernet,
                bits_per_second: megabits_to_bits(bits_per_second / BITS_PER_MEGABIT),
            }),
            _ => None,
        }
    }

    pub async fn read_link(virtual_machine: bool) -> Option<NetworkLink> {
        let interface = default_route_interface()?;
        let hardware = interface.InterfaceAndOperStatusFlags._bitfield & HARDWARE_INTERFACE != 0;

        link_of(
            interface.Type,
            hardware,
            interface.TransmitLinkSpeed,
            virtual_machine,
        )
    }
}

pub use system::read_link;

#[cfg(test)]
mod tests {
    use super::*;

    fn ethernet(megabits: Option<u64>) -> NetworkLink {
        NetworkLink {
            link_type: LinkType::Ethernet,
            bits_per_second: megabits.map(|megabits| megabits * BITS_PER_MEGABIT),
        }
    }

    #[cfg(target_os = "linux")]
    mod linux {
        use std::os::unix::fs::symlink;
        use std::path::{Path, PathBuf};

        use super::*;
        use crate::test_support::Sandbox;

        struct Interfaces {
            _sandbox: Sandbox,
            folder: PathBuf,
        }

        impl Interfaces {
            fn new() -> Self {
                let sandbox = Sandbox::new();
                let folder = PathBuf::from(sandbox.path(""));

                Self {
                    _sandbox: sandbox,
                    folder,
                }
            }

            fn add(&self, name: &str, files: &[(&str, &str)]) -> PathBuf {
                let interface = self.folder.join(name);

                std::fs::create_dir(&interface).unwrap();
                std::fs::write(interface.join("type"), "1\n").unwrap();

                for (file, contents) in files {
                    std::fs::write(interface.join(file), format!("{contents}\n")).unwrap();
                }

                interface
            }

            fn add_hardware(&self, name: &str, bus: &str, megabits: &str) -> PathBuf {
                let interface = self.add(name, &[("speed", megabits), ("operstate", "up")]);

                std::fs::create_dir(interface.join("device")).unwrap();
                symlink(
                    Path::new("../../../bus").join(bus),
                    interface.join("device/subsystem"),
                )
                .unwrap();
                interface
            }

            fn stack(&self, upper: &str, lower: &str) {
                symlink(
                    Path::new("..").join(lower),
                    self.folder.join(upper).join(format!("lower_{lower}")),
                )
                .unwrap();
            }

            fn link_through(&self, interface: &str, virtual_machine: bool) -> Option<NetworkLink> {
                let routes = format!(
                    "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\n\
                     docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\n\
                     {interface}\t00000000\t010011AC\t0003\t0\t0\t100\t00000000\n"
                );

                system::link_in(&self.folder, &routes, virtual_machine)
            }
        }

        #[test]
        fn a_wired_adapter_reports_the_speed_it_negotiated() {
            let interfaces = Interfaces::new();

            interfaces.add_hardware("eno1", "pci", "2500");

            assert_eq!(
                interfaces.link_through("eno1", false),
                Some(ethernet(Some(2500)))
            );
        }

        #[test]
        fn a_wired_adapter_without_a_readable_speed_reports_only_its_type() {
            let interfaces = Interfaces::new();

            interfaces.add_hardware("eno1", "pci", "-1");
            interfaces.add_hardware("eno2", "usb", "4294967295");

            assert_eq!(interfaces.link_through("eno1", false), Some(ethernet(None)));
            assert_eq!(interfaces.link_through("eno2", false), Some(ethernet(None)));
        }

        #[test]
        fn a_wireless_adapter_is_wifi_without_a_speed() {
            let interfaces = Interfaces::new();
            let interface = interfaces.add_hardware("wlp2s0", "pci", "-1");

            std::fs::create_dir(interface.join("wireless")).unwrap();

            assert_eq!(
                interfaces.link_through("wlp2s0", false),
                Some(NetworkLink::of(LinkType::Wifi))
            );
        }

        #[test]
        fn a_modem_is_mobile_data() {
            let interfaces = Interfaces::new();

            interfaces.add("wwan0", &[("uevent", "DEVTYPE=wwan\nINTERFACE=wwan0")]);

            assert_eq!(
                interfaces.link_through("wwan0", false),
                Some(NetworkLink::of(LinkType::Cellular))
            );
        }

        #[test]
        fn a_tunnel_that_carries_the_default_route_is_a_vpn() {
            let interfaces = Interfaces::new();

            interfaces.add("wg0", &[("type", "65534"), ("uevent", "DEVTYPE=wireguard")]);
            interfaces.add("tap0", &[("tun_flags", "0x1002")]);

            for tunnel in ["wg0", "tap0"] {
                assert_eq!(
                    interfaces.link_through(tunnel, false),
                    Some(NetworkLink::of(LinkType::Vpn))
                );
            }
        }

        #[test]
        fn a_virtual_machine_or_container_has_a_virtual_adapter() {
            let interfaces = Interfaces::new();

            interfaces.add_hardware("ens3", "virtio", "-1");
            interfaces.add_hardware("ens4", "pci", "1000");
            interfaces.add("eth0", &[("speed", "10000")]);

            assert_eq!(
                interfaces.link_through("ens3", false),
                Some(NetworkLink::of(LinkType::Virtual))
            );
            assert_eq!(
                interfaces.link_through("ens4", true),
                Some(NetworkLink::of(LinkType::Virtual))
            );
            assert_eq!(
                interfaces.link_through("eth0", false),
                Some(NetworkLink::of(LinkType::Virtual))
            );
        }

        #[test]
        fn a_bridge_reports_the_adapter_that_leaves_the_machine() {
            let interfaces = Interfaces::new();

            interfaces.add("vmbr0", &[("uevent", "DEVTYPE=bridge"), ("speed", "10000")]);
            interfaces.add("tap100i0", &[("tun_flags", "0x1002"), ("speed", "10000")]);
            interfaces.add("veth101i0", &[("speed", "10000")]);
            interfaces.add_hardware("eno1", "pci", "1000");
            std::fs::write(
                interfaces
                    .add_hardware("eno2", "pci", "-1")
                    .join("operstate"),
                "down\n",
            )
            .unwrap();

            for port in ["eno2", "tap100i0", "veth101i0", "eno1"] {
                interfaces.stack("vmbr0", port);
            }

            assert_eq!(
                interfaces.link_through("vmbr0", false),
                Some(ethernet(Some(1000)))
            );
        }

        #[test]
        fn a_bridge_between_containers_only_is_virtual() {
            let interfaces = Interfaces::new();

            interfaces.add("br0", &[("uevent", "DEVTYPE=bridge")]);
            interfaces.add("tap0", &[("tun_flags", "0x1002")]);
            interfaces.add("veth0", &[]);
            interfaces.stack("br0", "tap0");
            interfaces.stack("br0", "veth0");

            assert_eq!(
                interfaces.link_through("br0", false),
                Some(NetworkLink::of(LinkType::Virtual))
            );
        }

        #[test]
        fn a_bond_reports_its_combined_speed_through_a_bridge_and_a_vlan() {
            let interfaces = Interfaces::new();

            interfaces.add("br0", &[("uevent", "DEVTYPE=bridge"), ("speed", "-1")]);
            interfaces.add("bond0.20", &[("uevent", "DEVTYPE=vlan"), ("speed", "2000")]);
            interfaces.add("bond0", &[("uevent", "DEVTYPE=bond"), ("speed", "2000")]);
            interfaces.add_hardware("eno1", "pci", "1000");
            interfaces.add_hardware("eno2", "pci", "1000");
            interfaces.stack("br0", "bond0.20");
            interfaces.stack("bond0.20", "bond0");
            interfaces.stack("bond0", "eno1");
            interfaces.stack("bond0", "eno2");

            assert_eq!(
                interfaces.link_through("br0", false),
                Some(ethernet(Some(2000)))
            );
        }

        #[test]
        fn an_unknown_kind_of_interface_or_no_default_route_reports_nothing() {
            let interfaces = Interfaces::new();

            interfaces.add("ppp0", &[("type", "512")]);
            interfaces.add("loop0", &[]);
            interfaces.stack("loop0", "loop0");

            assert_eq!(interfaces.link_through("ppp0", false), None);
            assert_eq!(interfaces.link_through("missing0", false), None);
            assert_eq!(interfaces.link_through("loop0", false), None);
            assert_eq!(system::link_in(&interfaces.folder, "", false), None);
        }
    }

    mod mac {
        use super::*;
        use crate::network_link::mac_tools::{
            default_route_interface, is_tunnel, link, link_type, media_megabits,
        };

        const ROUTE: &str = "   route to: default\n\
            destination: default\n       mask: default\n    gateway: 192.0.2.1\n  interface: en7\n      \
            flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>\n";

        const PORTS: &str = "\nHardware Port: Ethernet\nDevice: en0\nEthernet Address: 00:00:5e:00:53:01\n\n\
            Hardware Port: USB 10/100/1G/2.5G LAN\nDevice: en7\nEthernet Address: 00:00:5e:00:53:02\n\n\
            Hardware Port: Thunderbolt Bridge\nDevice: bridge0\nEthernet Address: 00:00:5e:00:53:03\n\n\
            Hardware Port: Wi-Fi\nDevice: en1\nEthernet Address: 00:00:5e:00:53:04\n\n\
            Hardware Port: iPhone USB\nDevice: en9\nEthernet Address: 00:00:5e:00:53:05\n\n\
            VLAN Configurations\n===================\n";

        #[test]
        fn reads_the_interface_that_carries_the_default_route() {
            assert_eq!(default_route_interface(ROUTE), Some("en7"));
            assert_eq!(
                default_route_interface("route: writing to routing socket: not in table\n"),
                None
            );
        }

        #[test]
        fn names_each_hardware_port_by_how_it_connects() {
            assert_eq!(link_type(PORTS, "en7", false), Some(LinkType::Ethernet));
            assert_eq!(link_type(PORTS, "en0", false), Some(LinkType::Ethernet));
            assert_eq!(link_type(PORTS, "en1", false), Some(LinkType::Wifi));
            assert_eq!(link_type(PORTS, "en9", false), Some(LinkType::Cellular));
            assert_eq!(link_type(PORTS, "en0", true), Some(LinkType::Virtual));
            assert_eq!(link_type(PORTS, "en1", true), Some(LinkType::Wifi));
            assert_eq!(link_type(PORTS, "bridge0", false), None);
            assert_eq!(link_type(PORTS, "en4", false), None);
        }

        #[test]
        fn a_tunnel_is_known_by_its_name() {
            for tunnel in ["utun4", "ipsec0", "tap0"] {
                assert!(is_tunnel(tunnel));
            }

            for other in ["en0", "bridge0", "ppp0", "utun", "tunnel0"] {
                assert!(!is_tunnel(other));
            }
        }

        #[test]
        fn reads_the_speed_of_the_active_media() {
            let interface = |media: &str| {
                format!("en0: flags=8863<UP,RUNNING> mtu 1500\n\t{media}\n\tstatus: active\n")
            };

            for (media, megabits) in [
                ("media: autoselect (10Gbase-T <full-duplex>)", Some(10_000)),
                ("media: autoselect (5000Base-T <full-duplex>)", Some(5000)),
                (
                    "media: autoselect (2500Base-T <full-duplex,flow-control>)",
                    Some(2500),
                ),
                ("media: autoselect (1000baseT <full-duplex>)", Some(1000)),
                ("media: 25GBase-SR (25GBase-SR <full-duplex>)", Some(25_000)),
                ("media: 10Gbase-T <full-duplex>", Some(10_000)),
                ("media: autoselect (none)", None),
                ("media: autoselect", None),
                ("ether 00:00:5e:00:53:01", None),
            ] {
                assert_eq!(media_megabits(&interface(media)), megabits, "{media}");
            }
        }

        #[test]
        fn only_a_wired_link_reports_a_speed() {
            assert_eq!(link(LinkType::Ethernet, Some(2500)), ethernet(Some(2500)));
            assert_eq!(link(LinkType::Ethernet, Some(0)), ethernet(None));
            assert_eq!(
                link(LinkType::Wifi, Some(1200)),
                NetworkLink::of(LinkType::Wifi)
            );
        }
    }

    #[cfg(windows)]
    mod windows {
        use windows_sys::Win32::NetworkManagement::IpHelper::{
            IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211, IF_TYPE_PPP, IF_TYPE_PROP_VIRTUAL,
            IF_TYPE_SOFTWARE_LOOPBACK, IF_TYPE_WWANPP,
        };

        use super::*;
        use crate::network_link::system::link_of;

        #[test]
        fn names_each_interface_by_how_it_connects() {
            assert_eq!(
                link_of(IF_TYPE_ETHERNET_CSMACD, true, 2_500_000_000, false),
                Some(ethernet(Some(2500)))
            );
            assert_eq!(
                link_of(IF_TYPE_ETHERNET_CSMACD, true, 10_000_000_000, true),
                Some(NetworkLink::of(LinkType::Virtual))
            );
            assert_eq!(
                link_of(IF_TYPE_ETHERNET_CSMACD, false, 1_000_000_000, false),
                None
            );
            assert_eq!(
                link_of(IF_TYPE_IEEE80211, true, 866_000_000, false),
                Some(NetworkLink::of(LinkType::Wifi))
            );
            assert_eq!(
                link_of(IF_TYPE_WWANPP, true, 0, false),
                Some(NetworkLink::of(LinkType::Cellular))
            );
            assert_eq!(
                link_of(IF_TYPE_PROP_VIRTUAL, false, 0, false),
                Some(NetworkLink::of(LinkType::Vpn))
            );
            assert_eq!(link_of(IF_TYPE_SOFTWARE_LOOPBACK, false, 0, false), None);
            assert_eq!(link_of(IF_TYPE_PPP, false, 0, false), None);
        }
    }
}
