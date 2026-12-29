use std::time::Duration;

use super::{
    BLOCKED, CHANGED, Definition, Docker, Journal, Phase, RESTORE, Result, Review, SOURCE, control,
    docker, files, mounts, review, text, updates,
};
use serde_json::{Value, json};
use tokio::time::sleep;

use super::TOKEN;
const FILES_CHANGED: &str = "Files changed in the container. Review the update again.";
const STARTUP: &str = "The new service didn't start cleanly.";
const IDLE: &str = "The previous service is still running.";

fn running(value: &Value) -> bool {
    value["State"]["Running"] == true && value["State"]["Status"] == "running"
}
fn healthy(value: &Value, started: &str) -> bool {
    let check = &value["Config"]["Healthcheck"]["Test"][0];
    let health = &value["State"]["Health"]["Status"];
    running(value)
        && value["State"]["StartedAt"] == started
        && (health == "healthy" || (health.is_null() && (check.is_null() || check == "NONE")))
}

fn restarting(value: &Value) -> bool {
    value["State"]["Status"] == "restarting"
}

fn stopped(value: &Value) -> bool {
    value["State"]["Running"] == false
        && matches!(
            value["State"]["Status"].as_str(),
            Some("created" | "exited")
        )
}
fn policy(value: &Value) -> &Value {
    &value["HostConfig"]["RestartPolicy"]
}
fn disabled() -> Value {
    json!({"Name":"no","MaximumRetryCount":0})
}
fn name(value: &Value) -> Result<&str> {
    text(&value["Name"])?.strip_prefix('/').ok_or(CHANGED)
}

impl Docker<'_> {
    async fn set_tag(&self, image: &str, repo: &str, reference: &str) -> Result<()> {
        if !updates::valid_digest(image) {
            return Err(BLOCKED);
        }
        let (_, tag) = reference.rsplit_once(':').ok_or(CHANGED)?;
        let args = docker::query(&[("repo", repo), ("tag", tag)]);
        self.post(&format!("/images/{image}/tag?{args}"), None)
            .await?;
        if review::tagged(*self, reference).await?.as_deref() != Some(image) {
            return Err(BLOCKED);
        }
        Ok(())
    }

    async fn policy(&self, id: &str, policy_value: &Value) -> Result<()> {
        let value = self.required(id).await?;
        if policy(&value) != policy_value {
            self.post(
                &format!("/containers/{id}/update"),
                Some(&json!({"RestartPolicy":policy_value})),
            )
            .await?;
            if policy(&self.required(id).await?) != policy_value {
                return Err(BLOCKED);
            }
        }
        Ok(())
    }

    async fn stop(&self, id: &str) -> Result<()> {
        let current = self.required(id).await?;
        if !stopped(&current) {
            if (!running(&current) && !restarting(&current)) || policy(&current) != &disabled() {
                return Err(BLOCKED);
            }
            self.post(&format!("/containers/{id}/stop"), None).await?;
            if !stopped(&self.required(id).await?) {
                return Err(BLOCKED);
            }
        }
        Ok(())
    }
}

impl Journal {
    async fn check_daemon(&self, docker: Docker<'_>) -> Result<()> {
        if docker.daemon().await? != self.daemon {
            return Err("Switch back to the Docker engine that started this service update.");
        }
        Ok(())
    }

    fn verify_new(&self, new: &Value) -> Result<()> {
        if new["Config"]["Labels"][TOKEN] != self.token
            || new["Config"]["Labels"][SOURCE] != self.review.tag
            || new["Image"] != self.review.target
            || (name(new)? != self.temporary() && name(new)? != self.review.name)
        {
            return Err(BLOCKED);
        }
        Ok(())
    }

    async fn old(&self, docker: Docker<'_>) -> Result<Value> {
        let old = docker.required(&self.review.id).await?;
        if old["Image"] != self.review.previous
            || (name(&old)? != self.review.name && name(&old)? != self.backup())
            || (policy(&old) != &self.restart && policy(&old) != &disabled())
        {
            return Err(BLOCKED);
        }
        Ok(old)
    }

    async fn new_container(&self, docker: Docker<'_>) -> Result<Value> {
        let new = docker.required(self.candidate()?).await?;
        self.verify_new(&new)?;
        Ok(new)
    }

    pub async fn alone(&self, docker: Docker<'_>) -> Result<()> {
        let (c, _) = review::group(docker, &self.review.id, self.next.as_deref()).await?;
        let old = self.old(docker).await?;
        control::check_service(&c, &old)?;
        if !stopped(&old) || policy(&old) != &disabled() || name(&old)? != self.backup() {
            return Err(BLOCKED);
        }
        let new = self.new_container(docker).await?;
        if name(&new)? != self.review.name {
            return Err(BLOCKED);
        }
        mounts::verify(&old, &new)
    }

    pub async fn swap(
        &mut self,
        path: &str,
        docker: Docker<'_>,
        original: &Value,
        mut definition: Definition,
        check_access: impl Fn() -> Result<()>,
    ) -> Result<()> {
        definition.create["Labels"][TOKEN] = json!(self.token);
        definition.create["Labels"][super::PREVIOUS] = json!(self.review.id);
        self.record(path, Phase::Stage)?;
        let response = docker
            .post(
                &format!("/containers/create?name={}", self.temporary()),
                Some(&definition.create),
            )
            .await?;
        let next = docker::id(text(&response["Id"])?)?.to_owned();
        self.next = Some(next.clone());
        let staged = self.new_container(docker).await?;
        definition.verify(original, &staged)?;
        let (c, _) = review::group(docker, &self.review.id, Some(&next)).await?;
        let old = self.old(docker).await?;
        control::check_service(&c, &old)?;
        if !running(&old)
            || old["HostConfig"] != original["HostConfig"]
            || old["State"]["StartedAt"] != original["State"]["StartedAt"]
            || name(&old)? != self.review.name
        {
            return Err(CHANGED);
        }
        let before = files::changed_paths(docker, &old).await?;
        if files::review_paths(docker, &old, &before)
            .await?
            .fingerprint
            != self.review.files.fingerprint
        {
            return Err(FILES_CHANGED);
        }
        check_access()?;
        self.record(path, Phase::Swap)?;
        docker.policy(&self.review.id, &disabled()).await?;
        docker.stop(&self.review.id).await?;
        if files::changed_paths(docker, &old)
            .await?
            .difference(&before)
            .any(|path| !files::temporary(path))
        {
            return Err(FILES_CHANGED);
        }
        docker.rename(&self.review.id, &self.backup()).await?;
        docker.rename(&next, &self.review.name).await?;
        self.alone(docker).await?;
        definition.verify(original, &self.new_container(docker).await?)?;
        self.start_and_commit(path, docker, true).await
    }

    async fn start_and_commit(
        &mut self,
        path: &str,
        docker: Docker<'_>,
        start: bool,
    ) -> Result<()> {
        self.record(path, Phase::Starting)?;
        if start {
            docker
                .post(&format!("/containers/{}/start", self.candidate()?), None)
                .await?;
        }
        let started = match self.startup(docker).await {
            Ok(started) => started,
            Err(_) => return self.failed_start(path, docker).await,
        };
        self.alone(docker).await?;
        self.record(path, Phase::Commit)?;
        self.finish(path, docker, &started).await
    }

    async fn failed_start(&mut self, path: &str, docker: Docker<'_>) -> Result<()> {
        let new = self.new_container(docker).await?;
        if docker.inspect(&self.review.id).await?.is_none() {
            review::group(docker, self.candidate()?, None).await?;
            if policy(&new) == &disabled() {
                docker.policy(self.candidate()?, &self.restart).await?;
            }
            self.clear(path)?;
            return Err(STARTUP);
        }
        if policy(&new) != &disabled() {
            if policy(&new) != &self.restart {
                return Err(BLOCKED);
            }
            docker.policy(self.candidate()?, &disabled()).await?;
        }
        if self.phase != Phase::Starting {
            self.record(path, Phase::Starting)?;
        }
        docker.stop(self.candidate()?).await?;
        self.record(path, Phase::Failed)?;
        Err(RESTORE)
    }

    pub(super) async fn startup(&self, docker: Docker<'_>) -> Result<String> {
        let initial = self.new_container(docker).await?;
        let started = text(&initial["State"]["StartedAt"])?;
        let window = super::definition::startup_window(&initial["Config"])?;
        let start = tokio::time::Instant::now();
        while start.elapsed() < Duration::from_secs(window) {
            sleep(Duration::from_secs(1)).await;
            let new = self.new_container(docker).await?;
            if !running(&new)
                || policy(&new) != &disabled()
                || new["State"]["StartedAt"] != started
                || new["State"]["Health"]["Status"] == "unhealthy"
            {
                return Err(STARTUP);
            }
            if start.elapsed() >= Duration::from_secs(10) && healthy(&new, started) {
                return Ok(started.to_owned());
            }
        }
        Err(STARTUP)
    }

    async fn resume_commit(&mut self, path: &str, docker: Docker<'_>) -> Result<()> {
        let new = self.new_container(docker).await?;
        if name(&new)? != self.review.name
            || (policy(&new) != &disabled() && policy(&new) != &self.restart)
        {
            return Err(BLOCKED);
        }
        if docker.inspect(&self.review.id).await?.is_none() {
            review::group(docker, self.candidate()?, None).await?;
            if stopped(&new) && policy(&new) == &disabled() {
                docker
                    .post(&format!("/containers/{}/start", self.candidate()?), None)
                    .await?;
            }
            docker.policy(self.candidate()?, &self.restart).await?;
            return self.clear(path);
        }
        self.alone(docker).await?;
        if restarting(&new) {
            return self.failed_start(path, docker).await;
        }
        if !running(&new) && !stopped(&new) {
            return Err(BLOCKED);
        }
        docker.policy(self.candidate()?, &disabled()).await?;
        self.start_and_commit(path, docker, stopped(&new)).await
    }

    async fn finish(&mut self, path: &str, docker: Docker<'_>, started: &str) -> Result<()> {
        let new = self.new_container(docker).await?;
        if !healthy(&new, started) {
            return self.failed_start(path, docker).await;
        }
        docker.policy(self.candidate()?, &self.restart).await?;
        let (repo, reference) = updates::service_tag(&self.review.tag)?;
        let tagged = review::tagged(docker, &reference).await?;
        if tagged.as_ref() != Some(&self.review.target) {
            if tagged != self.tagged {
                return Err(BLOCKED);
            }
            if !self.moving_tag && tagged.as_ref() == Some(&self.review.previous) {
                self.moving_tag = true;
                self.record(path, Phase::Commit)?;
                if review::tagged(docker, &reference).await? != tagged {
                    return Err(BLOCKED);
                }
            }
            docker
                .set_tag(&self.review.target, &repo, &reference)
                .await?;
        }
        self.alone(docker).await?;
        if !healthy(&self.new_container(docker).await?, started) {
            return self.failed_start(path, docker).await;
        }
        docker.remove_stopped(&self.review.id).await?;
        self.clear(path)
    }

    async fn restore_tag(&self, docker: Docker<'_>) -> Result<()> {
        let Some(previous) = &self.tagged else {
            return Ok(());
        };
        if !self.moving_tag || previous != &self.review.previous || !updates::valid_digest(previous)
        {
            return Ok(());
        }
        let (repo, reference) = updates::service_tag(&self.review.tag)?;
        if review::tagged(docker, previous).await?.as_ref() == Some(previous)
            && review::tagged(docker, &reference).await?.as_ref() == Some(&self.review.target)
        {
            docker.set_tag(previous, &repo, &reference).await?;
        }
        Ok(())
    }

    async fn restore(&mut self, path: &str, docker: Docker<'_>) -> Result<()> {
        let next = self.candidate()?;
        let (c, _) = review::group(docker, &self.review.id, Some(next)).await?;
        let old = self.old(docker).await?;
        control::check_service(&c, &old)?;
        let new = docker.inspect(next).await?;
        if self.phase == Phase::Restore
            && self.review_for(&old, new.as_ref()).as_ref() != Ok(&self.review)
        {
            self.record(path, Phase::Failed)?;
            return Err(CHANGED);
        }
        if self.phase == Phase::Restore {
            self.restore_tag(docker).await?;
        }
        if let Some(new) = new {
            self.verify_new(&new)?;
            if !stopped(&new)
                || policy(&new) != &disabled()
                || self.phase == Phase::Restart
                || (self.phase == Phase::Swap && new["State"]["Status"] != "created")
            {
                return Err(BLOCKED);
            }
            if self.phase == Phase::Swap && running(&old) && policy(&old) == &disabled() {
                docker.stop(&self.review.id).await?;
            }
            docker.remove_stopped(next).await?;
        }
        if self.phase == Phase::Restore {
            self.record(path, Phase::Restart)?;
        }
        if name(&old)? != self.review.name {
            docker.rename(&self.review.id, &self.review.name).await?;
        }
        docker.policy(&self.review.id, &self.restart).await?;
        if stopped(&self.old(docker).await?) {
            review::group(docker, &self.review.id, None).await?;
            docker
                .post(&format!("/containers/{}/start", self.review.id), None)
                .await?;
        }
        self.clear(path)?;
        if !running(&self.old(docker).await?) {
            return Err(
                "Docker accepted the start but the previous service isn't running. Check it on the machine.",
            );
        }
        Ok(())
    }

    pub async fn recover(&mut self, path: &str, docker: Docker<'_>) -> Result<()> {
        self.check_daemon(docker).await?;
        if self.phase != Phase::Stage {
            let next = self.candidate()?;
            let new = docker.inspect(next).await?;
            if new.is_none() {
                let Some(old) = docker.inspect(&self.review.id).await? else {
                    return self.clear(path);
                };
                if running(&old)
                    && (name(&old)? == self.review.name || name(&old)? == self.backup())
                {
                    let (c, _) = review::group(docker, &self.review.id, None).await?;
                    control::check_service(&c, &old)?;
                    if old["Image"] != self.review.previous {
                        return Err(BLOCKED);
                    }
                    if name(&old)? == self.backup() {
                        docker.rename(&self.review.id, &self.review.name).await?;
                    }
                    if policy(&old) == &disabled() {
                        docker.policy(&self.review.id, &self.restart).await?;
                    }
                    return self.clear(path);
                }
                if stopped(&old) && matches!(self.phase, Phase::Starting | Phase::Commit) {
                    self.record(path, Phase::Failed)?;
                    return Err(RESTORE);
                }
            } else if self.phase == Phase::Failed
                && docker.inspect(&self.review.id).await?.is_none()
            {
                let new = new.ok_or(BLOCKED)?;
                self.verify_new(&new)?;
                review::group(docker, next, None).await?;
                if running(&new) && policy(&new) == &disabled() {
                    docker.policy(next, &self.restart).await?;
                }
                return self.clear(path);
            }
        }
        match self.phase {
            Phase::Stage => {
                if let Some(new) = docker
                    .read(&format!("/containers/{}/json", self.temporary()))
                    .await?
                {
                    self.verify_new(&new)?;
                    if new["State"]["Status"] != "created" {
                        return Err(BLOCKED);
                    }
                    docker.remove_stopped(text(&new["Id"])?).await?;
                }
                self.clear(path)
            }
            Phase::Swap | Phase::Restore | Phase::Restart => self.restore(path, docker).await,
            Phase::Starting => self.failed_start(path, docker).await,
            Phase::Failed => Err(RESTORE),
            Phase::Commit => self.resume_commit(path, docker).await,
        }
    }

    pub async fn restore_review(&self, docker: Docker<'_>) -> Result<Review> {
        self.check_daemon(docker).await?;
        let next = self.candidate()?;
        let (c, _) = review::group(docker, &self.review.id, Some(next)).await?;
        let old = self.old(docker).await?;
        control::check_service(&c, &old)?;
        let new = docker.inspect(next).await?;
        self.review_for(&old, new.as_ref())
    }

    fn review_for(&self, old: &Value, new: Option<&Value>) -> Result<Review> {
        if !stopped(old) {
            return Err(BLOCKED);
        }
        if let Some(new) = new {
            if name(old)? != self.backup() || policy(old) != &disabled() {
                return Err(BLOCKED);
            }
            self.verify_new(new)?;
            if name(new)? != self.review.name || !stopped(new) || policy(new) != &disabled() {
                return Err(BLOCKED);
            }
            mounts::verify(old, new)?;
        }
        let snapshot = |v: &Value| {
            json!([
                v["Id"],
                v["Name"],
                v["Config"],
                v["HostConfig"],
                v["Mounts"],
                v["RestartCount"],
                v["State"]["StartedAt"],
                v["State"]["FinishedAt"]
            ])
        };
        let mut review = self.review.clone();
        review.settings = crate::sha256_hex(
            &serde_json::to_vec(&json!([snapshot(old), new.map(snapshot)])).map_err(|_| BLOCKED)?,
        );
        review.files = super::files::Files::default();
        Ok(review)
    }

    pub async fn approve_restore(
        &mut self,
        path: &str,
        docker: Docker<'_>,
        review: Review,
    ) -> Result<()> {
        if self.phase != Phase::Failed || self.restore_review(docker).await? != review {
            return Err(CHANGED);
        }
        self.review = review;
        self.record(path, Phase::Restore)?;
        self.restore(path, docker).await
    }
}

pub(super) async fn update(path: &str, docker: Docker<'_>, review: Review) -> Result<()> {
    let service = review::Service::inspect(docker, &review.id).await?;
    let (expected, definition) = service.plan(docker, &review.digest).await?;
    if expected.files != review.files {
        return Err(FILES_CHANGED);
    }
    if expected != review {
        return Err(CHANGED);
    }
    control::check_access()?;
    let mut entry = Journal::new(
        docker.daemon().await?,
        expected,
        &definition,
        service.tagged,
    );
    let Err(error) = entry
        .swap(
            path,
            docker,
            &service.original,
            definition,
            control::check_access,
        )
        .await
    else {
        return Ok(());
    };
    let Some(mut saved) = Journal::load(path)? else {
        return Err(error);
    };
    let phase = saved.phase;
    saved.recover(path, docker).await?;
    match phase {
        Phase::Commit => Ok(()),
        Phase::Swap if error == FILES_CHANGED => Err(FILES_CHANGED),
        Phase::Swap => Err("The update failed. The previous service is running again."),
        Phase::Stage if error == docker::FAILED => Err(IDLE),
        _ => Err(error),
    }
}
