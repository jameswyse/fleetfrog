use std::fs;
use std::path::PathBuf;

use crate::actions::Context;
use crate::cancel::Cancel;
use crate::git::{CheckoutLocation, locate_checkout};
use crate::output::ActionOutput;
use crate::process::run_git;

pub struct Sandbox(PathBuf);

impl Sandbox {
    pub fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "fleetfrog-{}",
            crate::actions::trash::random_uuid()
        ));
        fs::create_dir(&root).unwrap();
        Self(root.canonicalize().unwrap())
    }

    pub fn path(&self, relative: &str) -> String {
        self.0
            .join(relative)
            .into_os_string()
            .into_string()
            .unwrap()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

pub fn context() -> Context<'static> {
    Context {
        guard: None,
        cleanup: None,
        cancel: Box::leak(Box::new(Cancel::new())),
        output: Box::leak(Box::new(ActionOutput::new())),
    }
}

pub async fn git(cwd: &str, args: &[&str]) -> String {
    let args = [&["-c", "maintenance.auto=false"], args].concat();
    run_git(cwd, &args).await.unwrap().trim().to_string()
}

pub async fn worktree_pair(home: &Sandbox) -> (CheckoutLocation, CheckoutLocation) {
    let main = home.path("main");
    let linked = home.path("linked");
    git(&home.path(""), &["init", "-q", "-b", "main", &main]).await;
    git(&main, &["config", "user.name", "Fixture"]).await;
    git(&main, &["config", "user.email", "fixture@example.com"]).await;
    git(&main, &["commit", "--allow-empty", "-m", "initial"]).await;
    git(&main, &["worktree", "add", "-b", "topic", &linked]).await;
    (
        locate_checkout(&main).await.unwrap(),
        locate_checkout(&linked).await.unwrap(),
    )
}
