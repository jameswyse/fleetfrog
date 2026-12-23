use std::ffi::OsStr;
use std::io;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

const EXIT_GRACE: Duration = Duration::from_secs(2);

pub struct Home<'a> {
    pub variable: &'static str,
    pub path: Option<&'a Path>,
}

pub struct Program {
    child: Child,
    input: Option<ChildStdin>,
    output: Lines<BufReader<ChildStdout>>,
}

impl Program {
    pub fn start(name: impl AsRef<OsStr>, args: &[&str], home: &Home<'_>) -> io::Result<Program> {
        let mut command = Command::new(name);

        command
            .args(args)
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0);

        match home.path {
            Some(path) => command.env(home.variable, path),
            None => command.env_remove(home.variable),
        };

        let mut child = command.spawn()?;
        let input = child.stdin.take();
        let output = child.stdout.take().ok_or(io::ErrorKind::BrokenPipe)?;

        Ok(Program {
            child,
            input,
            output: BufReader::new(output).lines(),
        })
    }

    pub async fn send(&mut self, message: &Value) -> io::Result<()> {
        let input = self.input.as_mut().ok_or(io::ErrorKind::BrokenPipe)?;

        input.write_all(format!("{message}\n").as_bytes()).await?;
        input.flush().await
    }

    pub async fn receive<T>(&mut self, wanted: impl Fn(&Value) -> Option<T>) -> io::Result<T> {
        loop {
            let line = self
                .output
                .next_line()
                .await?
                .ok_or(io::ErrorKind::UnexpectedEof)?;

            if let Some(found) = serde_json::from_str(&line).ok().as_ref().and_then(&wanted) {
                return Ok(found);
            }
        }
    }

    pub async fn output(mut self) -> io::Result<String> {
        self.input.take();

        let mut output = String::new();

        while let Some(line) = self.output.next_line().await? {
            output.push_str(&line);
            output.push('\n');
        }

        Ok(output)
    }

    pub async fn finish(mut self) {
        self.input.take();
        let output = async { while let Ok(Some(_)) = self.output.next_line().await {} };
        let _ = tokio::time::timeout(EXIT_GRACE, output).await;
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        if let Some(pid) = self.child.id() {
            // SAFETY: signals the process group this child leads, which it hasn't left yet.
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: Home = Home {
        variable: "FLEETFROG_TEST_HOME",
        path: None,
    };

    async fn start(script: &str) -> (Program, i32) {
        let mut program = Program::start("sh", &["-c", script], &HOME).unwrap();
        let helper = program
            .receive(|message| message.get("helper")?.as_i64())
            .await
            .unwrap();

        (program, helper as i32)
    }

    async fn ends(pid: i32) {
        let ended = async {
            // SAFETY: signal 0 only asks whether the process exists.
            while unsafe { libc::kill(pid, 0) } == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };

        tokio::time::timeout(Duration::from_secs(5), ended)
            .await
            .expect("the helper ends");
    }

    #[tokio::test]
    async fn giving_up_on_a_program_also_ends_what_it_started() {
        let (program, helper) =
            start(r#"sleep 300 & echo not json; echo "{\"helper\":$!}"; wait"#).await;

        drop(program);
        ends(helper).await;
    }

    #[tokio::test]
    async fn a_program_that_exits_by_itself_leaves_nothing_running() {
        let (program, helper) =
            start(r#"sleep 300 >&- & echo "{\"helper\":$!}"; read -r closed"#).await;

        program.finish().await;
        ends(helper).await;
    }
}
