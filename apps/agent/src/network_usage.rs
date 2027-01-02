use std::collections::HashMap;
use std::time::Duration;

use crate::core_protocol::NetworkSpeed;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Traffic {
    received: u64,
    sent: u64,
}

pub type Interfaces = HashMap<String, Traffic>;

fn counted_since(previous: u64, current: u64) -> u64 {
    current.checked_sub(previous).unwrap_or(current)
}

pub fn speed_between(
    previous: &Interfaces,
    current: &Interfaces,
    elapsed: Duration,
) -> Option<NetworkSpeed> {
    if current.is_empty() || elapsed.is_zero() {
        return None;
    }

    let (received, sent) = current
        .iter()
        .filter_map(|(name, now)| Some((previous.get(name)?, now)))
        .fold((0, 0), |(received, sent), (before, now)| {
            (
                received + counted_since(before.received, now.received),
                sent + counted_since(before.sent, now.sent),
            )
        });
    let per_second = |bytes: u64| (bytes as f64 / elapsed.as_secs_f64()).round() as u64;

    Some(NetworkSpeed {
        received_bytes_per_second: per_second(received),
        sent_bytes_per_second: per_second(sent),
    })
}

#[cfg(target_os = "linux")]
mod system {
    use std::path::Path;

    use super::{Interfaces, Traffic};

    fn is_hardware(interface: &Path) -> bool {
        interface.join("device").exists() && !interface.join("master/device").exists()
    }

    pub fn default_route_interface(routes: &str) -> Option<&str> {
        routes.lines().find_map(|line| {
            let mut fields = line.split_whitespace();
            let interface = fields.next()?;

            (fields.next()? == "00000000").then_some(interface)
        })
    }

    fn read_traffic(interface: &Path) -> Option<Traffic> {
        let count = |file: &str| {
            std::fs::read_to_string(interface.join("statistics").join(file))
                .ok()?
                .trim()
                .parse()
                .ok()
        };

        Some(Traffic {
            received: count("rx_bytes")?,
            sent: count("tx_bytes")?,
        })
    }

    pub fn interfaces_in(folder: &Path, routes: &str) -> Option<Interfaces> {
        let mut names: Vec<String> = std::fs::read_dir(folder)
            .ok()?
            .flatten()
            .filter(|entry| is_hardware(&entry.path()))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect();

        if names.is_empty() {
            names.extend(default_route_interface(routes).map(str::to_string));
        }

        Some(
            names
                .into_iter()
                .filter_map(|name| {
                    let traffic = read_traffic(&folder.join(&name))?;

                    Some((name, traffic))
                })
                .collect(),
        )
    }

    pub fn read_interfaces() -> Option<Interfaces> {
        interfaces_in(
            Path::new("/sys/class/net"),
            &std::fs::read_to_string("/proc/net/route").unwrap_or_default(),
        )
    }
}

#[cfg(target_os = "macos")]
mod system {
    use std::ffi::CStr;

    use super::{Interfaces, Traffic};

    fn is_hardware(name: &str) -> bool {
        name.strip_prefix("en")
            .is_some_and(|unit| !unit.is_empty() && unit.bytes().all(|byte| byte.is_ascii_digit()))
    }

    fn read_traffic(index: libc::c_uint) -> Option<Traffic> {
        let mut path = [
            libc::CTL_NET,
            libc::PF_LINK,
            libc::NETLINK_GENERIC,
            libc::IFMIB_IFDATA,
            index as libc::c_int,
            libc::IFDATA_GENERAL,
        ];
        let mut size = size_of::<libc::ifmibdata>();

        // SAFETY: `sysctl` writes at most `size` bytes into the zeroed struct.
        let data = unsafe {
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

            data.ifmd_data
        };

        Some(Traffic {
            received: data.ifi_ibytes,
            sent: data.ifi_obytes,
        })
    }

    pub fn read_interfaces() -> Option<Interfaces> {
        let mut interfaces = Interfaces::new();

        // SAFETY: the list ends with a null name, and each name is NUL-terminated until it is freed.
        unsafe {
            let list = libc::if_nameindex();

            if list.is_null() {
                return None;
            }

            let mut entry = list;

            while !(*entry).if_name.is_null() {
                if let Ok(name) = CStr::from_ptr((*entry).if_name).to_str()
                    && is_hardware(name)
                    && let Some(traffic) = read_traffic((*entry).if_index)
                {
                    interfaces.insert(name.to_string(), traffic);
                }

                entry = entry.add(1);
            }

            libc::if_freenameindex(list);
        }

        Some(interfaces)
    }
}

#[cfg(windows)]
mod system {
    pub fn read_interfaces() -> Option<super::Interfaces> {
        None
    }
}

#[cfg(target_os = "linux")]
pub use system::default_route_interface;
pub use system::read_interfaces;

#[cfg(test)]
mod tests {
    use super::*;

    fn interfaces(counts: &[(&str, u64, u64)]) -> Interfaces {
        counts
            .iter()
            .map(|(name, received, sent)| {
                let traffic = Traffic {
                    received: *received,
                    sent: *sent,
                };

                (name.to_string(), traffic)
            })
            .collect()
    }

    fn speed(previous: &[(&str, u64, u64)], current: &[(&str, u64, u64)]) -> Option<(u64, u64)> {
        speed_between(
            &interfaces(previous),
            &interfaces(current),
            Duration::from_secs(10),
        )
        .map(|speed| (speed.received_bytes_per_second, speed.sent_bytes_per_second))
    }

    #[test]
    fn adds_up_each_interface_over_the_time_between_reads() {
        assert_eq!(
            speed(
                &[("end0", 1_000, 500), ("wlan0", 70, 0)],
                &[("end0", 6_000, 700), ("wlan0", 170, 0)]
            ),
            Some((510, 20))
        );
    }

    #[test]
    fn a_counter_that_restarted_counts_from_zero() {
        assert_eq!(
            speed(&[("end0", 9_000_000, 9_000_000)], &[("end0", 400, 100)]),
            Some((40, 10))
        );
    }

    #[test]
    fn an_interface_that_came_or_went_adds_nothing() {
        assert_eq!(
            speed(
                &[("end0", 0, 0), ("usb0", 5_000, 5_000)],
                &[("end0", 100, 200), ("wlan0", 80_000, 80_000)]
            ),
            Some((10, 20))
        );
        assert_eq!(speed(&[("end0", 0, 0)], &[]), None);
    }

    #[cfg(target_os = "linux")]
    mod linux {
        use std::os::unix::fs::symlink;
        use std::path::Path;

        use super::*;
        use crate::test_support::Sandbox;

        fn add_interface(folder: &Path, name: &str, bytes: u64, hardware: bool) {
            let interface = folder.join(name);

            std::fs::create_dir_all(interface.join("statistics")).unwrap();
            std::fs::write(interface.join("statistics/rx_bytes"), format!("{bytes}\n")).unwrap();
            std::fs::write(interface.join("statistics/tx_bytes"), "0\n").unwrap();

            if hardware {
                std::fs::create_dir(interface.join("device")).unwrap();
            }
        }

        fn read(folder: &Path) -> Interfaces {
            let routes = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\n\
                docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\n\
                eth0\t00000000\t010011AC\t0003\t0\t0\t0\t00000000\n";

            system::interfaces_in(folder, routes).unwrap()
        }

        #[test]
        fn counts_bridged_bonded_and_accelerated_traffic_once() {
            let sandbox = Sandbox::new();
            let folder = sandbox.path("");
            let folder = Path::new(&folder);

            for (name, bytes, hardware) in [
                ("lo", 1, false),
                ("vmbr0", 2, false),
                ("veth101i0", 3, false),
                ("bond0", 4, false),
                ("eno1", 5, true),
                ("eno2", 6, true),
                ("eth0", 7, true),
                ("enP1s1", 8, true),
            ] {
                add_interface(folder, name, bytes, hardware);
            }

            symlink("../bond0", folder.join("eno1/master")).unwrap();
            symlink("../bond0", folder.join("eno2/master")).unwrap();
            symlink("../eth0", folder.join("enP1s1/master")).unwrap();

            assert_eq!(
                read(folder),
                interfaces(&[("eno1", 5, 0), ("eno2", 6, 0), ("eth0", 7, 0)])
            );
        }

        #[test]
        fn a_container_counts_the_interface_with_its_default_route() {
            let sandbox = Sandbox::new();
            let folder = sandbox.path("");
            let folder = Path::new(&folder);

            add_interface(folder, "lo", 1, false);
            add_interface(folder, "docker0", 2, false);
            add_interface(folder, "eth0", 3, false);

            assert_eq!(read(folder), interfaces(&[("eth0", 3, 0)]));
        }
    }
}
