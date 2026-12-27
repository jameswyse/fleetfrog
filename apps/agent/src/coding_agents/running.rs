use std::path::Path;

use super::programs::is_agent_executable;
use crate::process::run_tool;

pub async fn running_count() -> Option<usize> {
    let user = unsafe { libc::getuid() }.to_string();
    let flags = if cfg!(target_os = "macos") {
        "-wwx"
    } else {
        "-ww"
    };
    let list =
        async |format: &str| run_tool("/bin/ps", "/", &[flags, "-U", &user, "-o", format]).await;
    let output = if cfg!(target_os = "linux")
        && let Ok(paths) = list("ppid=,stat=,exe=").await
    {
        paths
    } else {
        list("ppid=,stat=,comm=").await.ok()?
    };
    Some(count(&output, std::process::id()))
}

fn count(output: &str, agent: u32) -> usize {
    output
        .lines()
        .filter(|line| {
            let Some((parent, rest)) = line.trim().split_once(char::is_whitespace) else {
                return false;
            };
            let Some((state, command)) = rest.trim_start().split_once(char::is_whitespace) else {
                return false;
            };
            parent.parse::<u32>().is_ok_and(|pid| pid != agent)
                && !state.starts_with('Z')
                && is_agent_executable(Path::new(command.trim_start()))
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_processes_by_executable_without_arguments_or_version_checks() {
        let processes = "  10  S+ codex
  10  R  codex
  12  SN /Applications/Agent Tools/claude
  12  S  /opt/claude/versions/2.0.1
  12  S  /opt/grok/grok-linux-x86_64
  20  S  opencode
  11  Z+ pi
  11  S  agent-host
  11  S  codex-helper
  11  S  node
  11  S  fleetfrog";
        assert_eq!(count(processes, 20), 5);
        assert_eq!(count("12 S /bin/sh\n12 R ps", 20), 0);
    }

    #[test]
    fn recognizes_grok_build_behind_its_launcher_without_counting_other_agent_hosts() {
        let grok = "12 S /home/dev/.grok/downloads/agent-host-2.0.25-linux-x86_64";
        let other = "12 S /opt/tools/agent-host-2.0.25-linux-x86_64";
        assert_eq!(count(grok, 20), 1);
        assert_eq!(count(other, 20), 0);
    }
}
