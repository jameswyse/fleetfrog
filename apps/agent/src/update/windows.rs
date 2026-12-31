mod release;
mod signature;

pub(crate) use release::release_version;
pub use release::{
    TargetError, UPDATES_ITSELF, newer_release_asset, released_file, target_version,
};
