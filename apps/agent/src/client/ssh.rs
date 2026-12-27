use super::connection::Account;
use serde_json::Value;
use std::{net::Ipv6Addr, os::unix::process::CommandExt, process::Command};

fn name_part(name: &str) -> bool {
    name.as_bytes()
        .first()
        .is_some_and(|first| first.is_ascii_alphanumeric() || *first == b'_')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
}

fn safe_destination(destination: &str) -> bool {
    let (user, host) = destination
        .split_once('@')
        .map_or((None, destination), |(user, host)| (Some(user), host));
    destination.len() <= 255
        && user.is_none_or(name_part)
        && (name_part(host) || host.parse::<Ipv6Addr>().is_ok())
}

fn destination(machine: &Value) -> Result<(&str, bool), String> {
    match &machine["sshName"] {
        Value::String(name) if safe_destination(name) => Ok((name, false)),
        Value::Null => machine["hostname"]
            .as_str()
            .filter(|hostname| safe_destination(hostname))
            .map(|hostname| (hostname, true))
            .ok_or_else(|| "Set an SSH name for this machine in its Settings.".into()),
        _ => Err("This machine's SSH name is invalid. Check it in the machine's Settings.".into()),
    }
}

pub async fn connect(account: &Account, name: &str) -> Result<(), String> {
    let machine = account.ssh_machine(name).await?;
    let (name, hostname) = destination(&machine)?;
    if hostname {
        eprintln!("Connecting to {name} using the machine's hostname.");
    } else {
        eprintln!("Connecting to {name}.");
    }

    let error = Command::new("ssh")
        .args(["-a", "--", name])
        .env_remove("FLEETFROG_TOKEN")
        .exec();
    Err(format!("Could not start OpenSSH. {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_destinations_can_reach_openssh() {
        for name in [
            "workshop",
            "Workshop_2",
            "worker@shop.example",
            "192.0.2.11",
            "user@2001:db8::1",
        ] {
            assert!(safe_destination(name), "{name}");
        }
        for name in [
            "",
            "-oProxyCommand=evil",
            "user@-target",
            "user@one@two",
            "shop\n",
            "shop\0",
            "shop -oProxyCommand=evil",
            "ssh://shop",
            "user@203.0.113.10:22",
        ] {
            assert!(!safe_destination(name), "{name:?}");
        }
    }
}
