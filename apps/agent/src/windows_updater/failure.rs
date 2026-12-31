use std::io::Result;

use serde::{Deserialize, Serialize};

use crate::windows_service::Places;

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFailure {
    id: String,
    pub version: String,
    pub message: String,
    pub rolled_back: bool,
}

impl UpdateFailure {
    pub fn new(version: &str, message: String, rolled_back: bool) -> Self {
        Self {
            id: crate::random_suffix(),
            version: version.into(),
            message,
            rolled_back,
        }
    }

    pub fn save(&self, places: &Places) -> Result<()> {
        std::fs::write(places.update_failure(), serde_json::to_vec(self)?)
    }

    pub fn unreported(places: &Places) -> Option<Self> {
        let failure: Self =
            serde_json::from_slice(&std::fs::read(places.update_failure()).ok()?).ok()?;
        let reported = std::fs::read_to_string(places.reported_update_failure()).ok();

        (reported.as_ref() != Some(&failure.id)).then_some(failure)
    }

    pub fn mark_reported(&self, places: &Places) -> Result<()> {
        std::fs::write(places.reported_update_failure(), &self.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_failure_is_reported_once() {
        let folder = std::env::temp_dir().join(format!("fleetfrog-{}", crate::random_suffix()));
        let places = Places::in_folder(folder.clone());

        std::fs::create_dir_all(places.activity()).unwrap();
        assert_eq!(UpdateFailure::unreported(&places), None);

        let first = UpdateFailure::new("2.0.0", "It stopped.".into(), true);

        first.save(&places).unwrap();
        assert_eq!(UpdateFailure::unreported(&places).as_ref(), Some(&first));
        first.mark_reported(&places).unwrap();
        assert_eq!(UpdateFailure::unreported(&places), None);

        let again = UpdateFailure::new("2.0.0", "It stopped.".into(), true);

        again.save(&places).unwrap();
        assert_eq!(UpdateFailure::unreported(&places), Some(again));
        std::fs::remove_dir_all(folder).unwrap();
    }
}
