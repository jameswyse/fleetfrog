use serde_json::{Value, json};

use super::{
    CHANGED, CURRENT, Container, Definition, Docker, FAILED, INCOMPLETE, Result, Review, SOURCE,
    array, control, definition, docker, object, text, updates,
};

const SHARED: &str =
    "Another container uses this service's mounts, links or namespaces. Update it on the machine.";
const SINGLE: &str = "Choose a Compose service with one running container.";
const TAG: &str = "The local tag points to another image. Check the service on the machine.";

pub(super) struct Service {
    pub original: Value,
    pub name: String,
    pub id: String,
    pub tag: String,
    pub repository: String,
    pub reference: String,
    files: super::files::Files,
    old: Value,
    shared: Vec<String>,
    pub tagged: Option<String>,
}

pub(super) fn uses_service(other: &Value, id: &str, name: &str) -> Result<bool> {
    let host = &other["HostConfig"];
    object(host)?;
    let matches = |s: &str| {
        let key = s
            .trim_start_matches('/')
            .split(':')
            .next()
            .unwrap_or_default();
        key == name || (!key.is_empty() && id.starts_with(key))
    };
    for key in ["NetworkMode", "PidMode", "IpcMode"] {
        if host[key]
            .as_str()
            .and_then(|s| s.strip_prefix("container:"))
            .is_some_and(matches)
        {
            return Ok(true);
        }
    }
    for key in ["VolumesFrom", "Links"] {
        for link in array(&host[key])? {
            if matches(text(link)?) {
                return Ok(true);
            }
        }
    }
    if let Some(networks) = other["NetworkSettings"]["Networks"].as_object() {
        for endpoint in networks.values() {
            for link in array(&endpoint["Links"])? {
                if matches(text(link)?) {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

pub(super) async fn group(
    docker: Docker<'_>,
    id: &str,
    other: Option<&str>,
) -> Result<(Container, Vec<Container>)> {
    docker::id(id)?;
    let mut all = super::super::list(docker.0).await.map_err(|_| FAILED)?;
    let index = all.iter().position(|c| c.id == id).ok_or(CHANGED)?;
    let c = all.remove(index);
    if c.protected {
        return Err(control::PROTECTED);
    }
    if c.manager.is_some() {
        return Err("Use the service's existing updater to install this image.");
    }
    if c.one_off
        || c.project.as_deref().is_none_or(str::is_empty)
        || c.service.as_deref().is_none_or(str::is_empty)
        || all.iter().any(|item| {
            Some(item.id.as_str()) != other
                && item.project == c.project
                && item.service == c.service
        })
    {
        return Err(SINGLE);
    }
    Ok((c, all))
}

pub(super) async fn tagged(docker: Docker<'_>, reference: &str) -> Result<Option<String>> {
    docker
        .read(&format!("/images/{reference}/json"))
        .await?
        .map(|v| text(&v["Id"]).map(str::to_owned))
        .transpose()
}

fn tag(config: &Value, id: &str) -> Result<String> {
    let image = text(&config["Image"])?;
    if image == id
        && let Some(source) = config["Labels"][SOURCE].as_str()
    {
        return Ok(source.into());
    }
    Ok(image.into())
}

impl Service {
    pub async fn inspect(docker: Docker<'_>, id: &str) -> Result<Self> {
        let (c, others) = group(docker, id, None).await?;
        if c.state != "running" {
            return Err(SINGLE);
        }
        docker::name(&c.name)?;
        let original = docker.required(id).await?;
        control::check_service(&c, &original)?;
        definition::validate(&original)?;
        if !updates::valid_digest(&c.image_id) || original["Image"] != c.image_id {
            return Err(CHANGED);
        }
        let config = &original["Config"];
        text(&config["Labels"]["com.docker.compose.config-hash"])?;
        let tag = tag(config, &c.image_id)?;
        let (repository, reference) = updates::service_tag(&tag)?;
        let old = docker
            .read(&format!("/images/{}/json?manifests=1", c.image_id))
            .await?
            .ok_or(INCOMPLETE)?;
        updates::source(docker.0, &old, &repository).await?;
        definition::plan(&original, &old, &old, &tag)?;
        for endpoint in object(&original["NetworkSettings"]["Networks"])?.values() {
            let key = docker::id(text(&endpoint["NetworkID"])?)?;
            let network = docker
                .read(&format!("/networks/{key}"))
                .await?
                .ok_or(CHANGED)?;
            if network["Id"] != key
                || !matches!(network["Driver"].as_str(), Some("bridge" | "host" | "null"))
            {
                return Err("Update services with custom networking on the machine.");
            }
        }
        let files = super::files::check(docker, &original).await?;
        let mut shared = Vec::new();
        for item in others {
            let data = docker.required(&item.id).await?;
            if uses_service(&data, id, &c.name)? {
                return Err(SHARED);
            }
            if let Ok(other) = self::tag(&data["Config"], &item.image_id)
                && updates::service_tag(&other).is_ok_and(|(_, r)| r == reference)
            {
                shared.push(item.name);
            }
        }
        shared.sort();
        let tagged = tagged(docker, &reference).await?;
        Ok(Self {
            files,
            original,
            name: c.name,
            id: id.to_owned(),
            tag,
            reference,
            repository,
            old,
            shared,
            tagged,
        })
    }

    pub async fn pull(&self, docker: Docker<'_>) -> Result<String> {
        let digest = updates::latest(&self.repository, &self.reference, text(&self.old["Id"])?)?;
        let mut platform = format!(
            "{}/{}",
            text(&self.old["Os"])?,
            text(&self.old["Architecture"])?
        );
        if let Some(v) = self.old["Variant"].as_str() {
            platform.push('/');
            platform.push_str(v)
        }
        control::check_access()?;
        docker.pull(&self.repository, &digest, &platform).await?;
        Ok(digest)
    }

    pub async fn plan(&self, docker: Docker<'_>, digest: &str) -> Result<(Review, Definition)> {
        if !updates::valid_digest(digest) {
            return Err(CHANGED);
        }
        let image = docker
            .read(&format!(
                "/images/{}@{digest}/json?manifests=1",
                self.repository
            ))
            .await?
            .ok_or(CHANGED)?;
        let target = text(&image["Id"])?;
        if !updates::valid_digest(target) {
            return Err(INCOMPLETE);
        }
        if target == self.old["Id"]
            || (definition::manifest(&self.old).is_ok()
                && definition::manifest(&self.old) == definition::manifest(&image))
        {
            return Err(CURRENT);
        }
        if self
            .tagged
            .as_ref()
            .is_some_and(|id| id != &self.old["Id"] && id != target)
        {
            return Err(TAG);
        }
        let definition = definition::plan(&self.original, &self.old, &image, &self.tag)?;
        let settings = crate::sha256_hex(
            &serde_json::to_vec(&json!([
                definition.create,
                definition.restart,
                self.tagged,
                self.original["State"]["StartedAt"]
            ]))
            .map_err(|_| INCOMPLETE)?,
        );
        let review = Review {
            id: self.id.clone(),
            name: self.name.clone(),
            tag: self.tag.clone(),
            previous: text(&self.old["Id"])?.into(),
            target: target.into(),
            digest: digest.into(),
            settings,
            files: self.files.clone(),
            volumes: definition.volumes.clone(),
            changes: definition.changes.clone(),
            shared: self.shared.clone(),
        };
        Ok((review, definition))
    }
}
