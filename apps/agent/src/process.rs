//! Running Git and the other tools the agent reads from.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStderr, ChildStdout, Command};
use tokio::sync::watch;

use crate::output::{ActionOutput, redact_credentials};
use crate::paths;
use crate::silent_drives::{NOT_ANSWERING, Silent};

/// Settings every Git command runs with, so that reading a repository runs none of its hooks, its
/// file system monitor or its signature checker. Actions add `core.askPass=` for the remotes they
/// reach. The repository's own configuration can still name programs that Git runs: clean and process
/// filters when it reads status, `core.sshCommand` and credential helpers when it fetches, and the
/// signature checker when it pulls with `merge.verifySignatures`. Git LFS and people's own sign-in
/// need them, so a repository in a scanned folder is trusted.
const GIT_CONFIG_ARGS: [&str; 6] = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "log.showSignature=false",
];

/// The transports Git may use, so a remote helper such as `ext::` never runs. Clones allow fewer.
const GIT_PROTOCOLS: &str = "file:git:http:https:ssh";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandFailed {
    pub unavailable: bool,
    pub message: String,
}

impl From<Silent> for CommandFailed {
    fn from(Silent: Silent) -> Self {
        CommandFailed {
            unavailable: true,
            message: NOT_ANSWERING.into(),
        }
    }
}

impl std::fmt::Display for CommandFailed {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

/// How a Git action ended short of success.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GitError {
    /// Git ran and failed. The message is usually Git's own.
    Failed(String),
    /// Cancelling or disconnecting stopped it.
    Interrupted,
}

impl From<CommandFailed> for GitError {
    fn from(error: CommandFailed) -> Self {
        GitError::Failed(error.message)
    }
}

/// A signal that stops whatever waits on it: a cancelled action, or a session that is ending.
#[derive(Clone)]
pub struct Cancel {
    own: Arc<watch::Sender<bool>>,
    /// Signals that cancel this one too, such as the session an action runs in.
    ancestors: Vec<Arc<watch::Sender<bool>>>,
}

impl Cancel {
    pub fn new() -> Cancel {
        Cancel {
            own: Arc::new(watch::channel(false).0),
            ancestors: Vec::new(),
        }
    }

    /// A signal cancelled by its own `cancel` or by this one's.
    pub fn child(&self) -> Cancel {
        let mut ancestors = self.ancestors.clone();

        ancestors.push(self.own.clone());

        Cancel {
            own: Arc::new(watch::channel(false).0),
            ancestors,
        }
    }

    pub fn cancel(&self) {
        self.own.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        std::iter::once(&self.own)
            .chain(&self.ancestors)
            .any(|signal| *signal.borrow())
    }

    pub async fn unless_cancelled<T>(&self, future: impl Future<Output = T>) -> Option<T> {
        tokio::select! {
            biased;
            () = self.cancelled() => None,
            value = future => Some(value),
        }
    }

    /// Completes once cancelled, and never for a signal nobody cancels.
    pub async fn cancelled(&self) {
        let waits = std::iter::once(&self.own)
            .chain(&self.ancestors)
            .map(|signal| {
                let mut receiver = signal.subscribe();

                Box::pin(async move {
                    let _ = receiver.wait_for(|cancelled| *cancelled).await;
                })
            });

        futures_util::future::select_all(waits).await;
    }
}

const APPLE_GIT_LAUNCHER: &str = "/usr/bin/git";

static GIT_BEHIND_APPLE_LAUNCHER: Mutex<Option<PathBuf>> = Mutex::new(None);

fn runs_apple_git_launcher() -> bool {
    cfg!(target_os = "macos")
        && std::env::var_os("PATH").is_some_and(|path| {
            std::env::split_paths(&path)
                .map(|directory| directory.join("git"))
                .find(|git| git.is_file())
                .is_some_and(|git| git == Path::new(APPLE_GIT_LAUNCHER))
        })
}

pub async fn look_behind_apple_git_launcher() {
    let git = if runs_apple_git_launcher() {
        run_tool("/usr/bin/xcrun", "/", &["--find", "git"])
            .await
            .ok()
            .map(|found| PathBuf::from(found.trim_end()))
    } else {
        None
    };

    *GIT_BEHIND_APPLE_LAUNCHER.lock().unwrap() = git;
}

fn git_program() -> PathBuf {
    GIT_BEHIND_APPLE_LAUNCHER
        .lock()
        .unwrap()
        .clone()
        .filter(|git| git.is_file())
        .unwrap_or_else(|| "git".into())
}

/// Git status reads must not take the index lock and race the developer's own Git commands. The
/// same environment suits the other tools: no prompts and untranslated output.
fn tool_command(tool: &str, cwd: &str) -> Command {
    let program = match tool {
        "git" => git_program(),
        _ => tool.into(),
    };
    let mut command = Command::new(program);

    command
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", GIT_PROTOCOLS)
        .env("LC_ALL", "C")
        .env("TAILSCALE_BE_CLI", "1")
        .stdin(Stdio::null())
        .kill_on_drop(true);

    if tool == "git" {
        command
            .current_dir("/")
            .env("GIT_CEILING_DIRECTORIES", paths::dirname(cwd))
            .args(["-C", cwd])
            .args(GIT_CONFIG_ARGS);
    } else {
        command.current_dir(cwd);
    }

    command
}

fn spawn_error(tool: &str, error: &std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::NotFound => format!("spawn {tool} ENOENT"),
        _ => format!("spawn {tool}: {error}"),
    }
}

const TOOL_TIMEOUT: Duration = Duration::from_secs(60);
const LARGEST_OUTPUT: u64 = 128 * 1024 * 1024;
const LARGEST_ERROR_OUTPUT: u64 = 64 * 1024;

fn drop_unfinished_line(text: &mut Vec<u8>) {
    let finished = text
        .iter()
        .rposition(|byte| *byte == b'\n')
        .map_or(0, |end| end + 1);

    text.truncate(finished);
}

async fn read_tool_output(pipe: ChildStdout) -> std::io::Result<Vec<u8>> {
    let mut output = Vec::new();

    pipe.take(LARGEST_OUTPUT + 1)
        .read_to_end(&mut output)
        .await?;

    if output.len() as u64 > LARGEST_OUTPUT {
        return Err(std::io::Error::other("It printed more than 128 MB."));
    }

    Ok(output)
}

async fn read_tool_errors(mut pipe: ChildStderr) -> std::io::Result<Vec<u8>> {
    let mut errors = Vec::new();

    (&mut pipe)
        .take(LARGEST_ERROR_OUTPUT)
        .read_to_end(&mut errors)
        .await?;

    if tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await? > 0 {
        drop_unfinished_line(&mut errors);
    }

    Ok(errors)
}

pub fn signal_group(leader: u32, signal: i32) {
    unsafe {
        libc::kill(-(leader as i32), signal);
    }
}

pub struct ToolProcesses(Child);

impl ToolProcesses {
    pub fn start(command: &mut Command) -> std::io::Result<ToolProcesses> {
        command
            .process_group(0)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map(ToolProcesses)
    }

    pub fn leader(&self) -> Option<u32> {
        self.0.id()
    }

    pub async fn finish(
        mut self,
        read_output: impl AsyncFnOnce(ChildStdout) -> std::io::Result<Vec<u8>>,
        read_errors: impl AsyncFnOnce(ChildStderr) -> std::io::Result<Vec<u8>>,
    ) -> std::io::Result<Output> {
        let (Some(output), Some(errors)) = (self.0.stdout.take(), self.0.stderr.take()) else {
            return Err(std::io::ErrorKind::BrokenPipe.into());
        };
        let (stdout, stderr) = tokio::try_join!(read_output(output), read_errors(errors))?;

        Ok(Output {
            status: self.0.wait().await?,
            stdout,
            stderr,
        })
    }
}

impl Drop for ToolProcesses {
    fn drop(&mut self) {
        if let Some(leader) = self.leader() {
            signal_group(leader, libc::SIGKILL);
        }
    }
}

/// Runs a tool and returns its standard output, failing with its standard error.
pub async fn run_tool(tool: &str, cwd: &str, args: &[&str]) -> Result<String, CommandFailed> {
    let bytes = run_tool_bytes(tool, cwd, args).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub async fn run_tool_bytes(
    tool: &str,
    cwd: &str,
    args: &[&str],
) -> Result<Vec<u8>, CommandFailed> {
    let command_line = || {
        std::iter::once(tool)
            .chain(args.iter().copied())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let mut command = tool_command(tool, cwd);
    let checking_local_objects =
        tool == "git" && args.starts_with(&["rev-list", "--ignore-missing"]);
    if checking_local_objects {
        command.env("GIT_NO_LAZY_FETCH", "1");
    }
    command.args(args);

    let processes = ToolProcesses::start(&mut command).map_err(|error| CommandFailed {
        unavailable: crate::silent_drives::drive_failed(&error),
        message: spawn_error(tool, &error),
    })?;
    let output = match tokio::time::timeout(
        TOOL_TIMEOUT,
        processes.finish(read_tool_output, read_tool_errors),
    )
    .await
    {
        Err(_) => {
            return Err(CommandFailed {
                unavailable: true,
                message: format!("Command failed: {}", command_line()),
            });
        }
        Ok(Err(error)) => {
            return Err(CommandFailed {
                unavailable: crate::silent_drives::drive_failed(&error),
                message: format!("Command failed: {}. {error}", command_line()),
            });
        }
        Ok(Ok(output)) => output,
    };

    let stderr = String::from_utf8_lossy(&output.stderr);
    let stderr = stderr.trim();
    let unavailable = tool == "git"
        && (!output.status.success()
            || args.first() == Some(&"status") && !args.contains(&"--ignored"))
        && stderr
            .lines()
            .any(crate::silent_drives::drive_error_message);
    let incomplete = tool == "git"
        && args.contains(&"for-each-ref")
        && stderr
            .lines()
            .any(|line| line.starts_with("warning: ignoring broken ref "));
    if output.status.success()
        && !unavailable
        && !incomplete
        && !(checking_local_objects && !stderr.is_empty())
    {
        return Ok(output.stdout);
    }

    Err(CommandFailed {
        unavailable,
        message: if stderr.is_empty() {
            format!("Command failed: {}", command_line())
        } else {
            redact_credentials(stderr)
        },
    })
}

pub async fn run_git(cwd: &str, args: &[&str]) -> Result<String, CommandFailed> {
    run_tool("git", cwd, args).await
}

/// Git actions that take longer than this are stopped. A clone of a large repository fits.
const ACTION_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const ERROR_LINES: usize = 5;
const ERROR_TAIL_BYTES: usize = 4096;

pub struct GitAction<'a> {
    pub cwd: &'a str,
    pub args: Vec<String>,
    /// Receives Git's output as it arrives, or nothing for an action nobody watches.
    pub output: Option<&'a ActionOutput>,
    /// Extra variables, such as `GIT_ALLOW_PROTOCOL` for clones.
    pub environment: &'a [(&'a str, &'a str)],
    /// Written to Git's standard input, such as commands for `update-ref --stdin`.
    pub input: Option<String>,
    pub timeout: Duration,
}

impl<'a> GitAction<'a> {
    pub fn new(cwd: &'a str, args: &[&str], output: &'a ActionOutput) -> GitAction<'a> {
        GitAction {
            output: Some(output),
            ..GitAction::quiet(cwd, args)
        }
    }

    pub fn quiet(cwd: &'a str, args: &[&str]) -> GitAction<'a> {
        GitAction {
            cwd,
            args: args.iter().map(|arg| arg.to_string()).collect(),
            output: None,
            environment: &[],
            input: None,
            timeout: ACTION_TIMEOUT,
        }
    }
}

/// Reads a pipe, passing its text on as it arrives and keeping the last bytes of it when asked.
async fn pump(
    mut pipe: impl AsyncRead + Unpin,
    output: Option<&ActionOutput>,
    keep_tail: bool,
) -> String {
    let mut buffer = [0u8; 8192];
    let mut pending: Vec<u8> = Vec::new();
    let mut tail = String::new();

    loop {
        let read = match pipe.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };

        pending.extend_from_slice(&buffer[..read]);

        // A character split across reads waits for its remaining bytes.
        let complete = match std::str::from_utf8(&pending) {
            Ok(_) => pending.len(),
            Err(error) if error.error_len().is_none() => error.valid_up_to(),
            Err(_) => pending.len(),
        };
        let text = String::from_utf8_lossy(&pending[..complete]).into_owned();

        pending.drain(..complete);

        if let Some(output) = output {
            output.write(&text);
        }

        if keep_tail {
            tail.push_str(&text);

            if tail.len() > ERROR_TAIL_BYTES {
                let mut cut = tail.len() - ERROR_TAIL_BYTES;

                while !tail.is_char_boundary(cut) {
                    cut += 1;
                }

                tail.drain(..cut);
            }
        }
    }

    tail
}

fn signal_name(signal: i32) -> String {
    let name = match signal {
        libc::SIGHUP => "SIGHUP",
        libc::SIGINT => "SIGINT",
        libc::SIGKILL => "SIGKILL",
        libc::SIGPIPE => "SIGPIPE",
        libc::SIGTERM => "SIGTERM",
        libc::SIGSEGV => "SIGSEGV",
        libc::SIGABRT => "SIGABRT",
        _ => return format!("signal {signal}"),
    };

    name.to_string()
}

/// Runs Git for an action. Git runs in its own session with no terminal, so SSH fails instead of
/// prompting, and with hooks disabled, so no repository code runs. Cancelling stops Git and
/// anything it started, and waits for them to exit so their locks are gone.
pub async fn run_git_action(action: GitAction<'_>, cancel: &Cancel) -> Result<(), GitError> {
    use std::os::unix::process::ExitStatusExt;

    if cancel.is_cancelled() {
        return Err(GitError::Interrupted);
    }

    let mut args: Vec<String> = ["-c", "core.askPass="].map(String::from).to_vec();

    let listing_commits = action.args.first().is_some_and(|arg| arg == "rev-list");
    args.extend(action.args);

    let mut command = tool_command("git", action.cwd);

    // Without an askpass program, SSH can't ask for a passphrase or a new host key, and Git
    // Credential Manager doesn't open a window. Helpers that answer silently still work.
    command
        .args(&args)
        .env_remove("GIT_ASKPASS")
        .env_remove("SSH_ASKPASS")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    for (name, value) in action.environment {
        command.env(name, value);
    }

    // SAFETY: `setsid` is async-signal-safe and only detaches the child from the terminal.
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }

    let mut child = command
        .spawn()
        .map_err(|error| GitError::Failed(spawn_error("git", &error)))?;
    let leader = child.id();
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let input = action.input.unwrap_or_default();
    let output = action.output;
    let running = async {
        // Git sees the input, or else an immediate end of input, never a terminal. It is written
        // while the output is read, so neither side waits on a full pipe.
        let writing = async {
            if let Some(mut pipe) = stdin.take() {
                let _ = pipe.write_all(input.as_bytes()).await;
            }
        };
        let reading = async {
            match stdout {
                Some(pipe) => pump(pipe, output, false).await,
                None => String::new(),
            }
        };
        let errors = async {
            match stderr {
                Some(pipe) => pump(pipe, output, true).await,
                None => String::new(),
            }
        };
        let (_, _, tail) = tokio::join!(writing, reading, errors);

        (child.wait().await, tail)
    };

    enum Ended {
        Exited(std::io::Result<std::process::ExitStatus>, String),
        Cancelled,
        TimedOut,
    }

    let ended = tokio::select! {
        biased;
        _ = cancel.cancelled() => Ended::Cancelled,
        (status, tail) = running => Ended::Exited(status, tail),
        _ = tokio::time::sleep(action.timeout) => Ended::TimedOut,
    };

    let (status, tail) = match ended {
        Ended::Exited(status, tail) => (status, tail),
        stopped => {
            if let Some(leader) = leader {
                signal_group(leader, libc::SIGTERM);
            }

            let _ = child.wait().await;

            return Err(match stopped {
                Ended::Cancelled => GitError::Interrupted,
                _ => GitError::Failed(format!(
                    "Git took longer than {}m and was stopped.",
                    action.timeout.as_secs() / 60
                )),
            });
        }
    };

    let status = status.map_err(|error| GitError::Failed(error.to_string()))?;

    if status.success()
        && !(listing_commits
            && tail.lines().any(|line| {
                line.starts_with("warning: ignoring broken ref ")
                    || crate::silent_drives::drive_error_message(line)
            }))
    {
        return Ok(());
    }

    let lines: Vec<&str> = tail
        .split(['\r', '\n'])
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let last = lines[lines.len().saturating_sub(ERROR_LINES)..].join("\n");

    Err(GitError::Failed(if !last.is_empty() {
        redact_credentials(&last)
    } else if let Some(code) = status.code() {
        format!("git exited with code {code}")
    } else {
        format!(
            "git exited with signal {}",
            signal_name(status.signal().unwrap_or(0))
        )
    }))
}

/// Paths per `du` call, well inside every platform's argument limit.
const DU_BATCH: usize = 200;

const PATHS_PER_CHECK: usize = 200;

pub fn ignored_by_git(repository: &Path, paths: &[&Path], stop: &Cancel) -> HashSet<PathBuf> {
    paths
        .chunks(PATHS_PER_CHECK)
        .take_while(|_| !stop.is_cancelled())
        .filter_map(|paths| {
            tool_command("git", &repository.to_string_lossy())
                .into_std()
                .args(["-c", "core.quotePath=false", "check-ignore", "--"])
                .args(paths.iter().map(|path| Path::new(".").join(path)))
                .stderr(Stdio::null())
                .output()
                .ok()
        })
        .flat_map(|output| {
            output
                .stdout
                .split(|byte| *byte == b'\n')
                .filter_map(|path| Path::new(OsStr::from_bytes(path)).strip_prefix(".").ok())
                .map(Path::to_path_buf)
                .collect::<Vec<_>>()
        })
        .collect()
}

/// What each path takes up on disk, in bytes, as `du` counts it, so hard links and sparse files
/// count once. Paths are relative to `cwd`, and a path that can't be measured counts as zero.
pub async fn disk_usage(cwd: &str, paths: &[String]) -> Vec<u64> {
    let mut sizes = std::collections::HashMap::new();

    for batch in paths.chunks(DU_BATCH) {
        let mut command = tool_command("du", "/");

        command
            .arg("-sk")
            .arg("--")
            .args(batch.iter().map(|path| paths::resolve(cwd, path)));

        // `du` still prints what it could measure when some path vanished, so its exit code is
        // ignored.
        if let Ok(Ok(output)) =
            tokio::time::timeout(Duration::from_secs(120), command.output()).await
        {
            for line in String::from_utf8_lossy(&output.stdout).split('\n') {
                if let Some((size, path)) = line.split_once('\t')
                    && let Ok(kilobytes) = size.trim().parse::<u64>()
                {
                    sizes.insert(path.to_string(), kilobytes * 1024);
                }
            }
        }
    }

    paths
        .iter()
        .map(|path| sizes.get(&paths::resolve(cwd, path)).copied().unwrap_or(0))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    #[tokio::test(start_paused = true)]
    async fn a_command_timeout_is_distinct_from_a_git_failure() {
        let failure = run_tool("sleep", "/", &["3600"]).await.unwrap_err();
        assert!(failure.unavailable);
    }

    #[tokio::test]
    async fn stopping_a_tool_stops_what_it_started() {
        let home = Sandbox::new();
        let folder = home.path("");
        let running = tokio::spawn(async move {
            let script = "(touch started; sleep 1; touch survived) & wait";

            run_tool("sh", &folder, &["-c", script]).await
        });

        tokio::time::timeout(Duration::from_secs(10), async {
            while !Path::new(&home.path("started")).exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the tool starts");
        running.abort();
        tokio::time::sleep(Duration::from_millis(1500)).await;

        assert!(!Path::new(&home.path("survived")).exists());
    }

    #[tokio::test]
    async fn an_error_cut_short_never_shows_part_of_a_credential() {
        let script = "echo 'fatal: no harvest' >&2
            printf 'https://gardener:' >&2
            head -c 100000 /dev/zero | tr '\\0' s >&2
            printf '@orchard.test' >&2
            exit 1";
        let failed = run_tool("sh", "/", &["-c", script]).await.unwrap_err();

        assert_eq!(failed.message, "fatal: no harvest");
    }

    #[tokio::test]
    async fn a_tool_that_never_stops_printing_fails_instead_of_filling_memory() {
        let failed = run_tool_bytes("yes", "/", &["mango"]).await.unwrap_err();

        assert!(failed.message.contains("128 MB"), "{failed}");
    }
}
