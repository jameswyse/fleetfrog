use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use objc2_foundation::NSBundle;

use crate::installed_app;
use crate::instance;
use crate::version::{AGENT_VERSION, agent_build};

const ICON: &[u8] = include_bytes!("FleetFrog.icns");
const MACH_O_64: u32 = 0xfeed_facf;
const MACH_O_HEADER: usize = 32;
const LC_UUID: u32 = 0x1b;
const UUID_LENGTH: usize = 16;
const APP_UUID_CHANGE: u8 = 0x0f;

pub fn running_identifier() -> Option<String> {
    NSBundle::mainBundle()
        .bundleIdentifier()
        .map(|identifier| identifier.to_string())
}

pub fn is_installed_app() -> bool {
    running_identifier().is_some_and(|identifier| installed_app::is_identifier(&identifier))
}

pub fn take_instance_from_bundle() {
    if let Some(identifier) = running_identifier()
        && let Some(name) = installed_app::instance_in(&identifier)
    {
        instance::take_from_bundle(name);
    }
}

fn name() -> String {
    match instance::current() {
        Some(name) => format!("FleetFrog {name}"),
        None => "FleetFrog".into(),
    }
}

pub fn write_unsigned_app(application: &Path) -> Result<(), String> {
    let agent = std::env::current_exe().map_err(|error| error.to_string())?;
    let mut program = std::fs::read(agent).map_err(|error| error.to_string())?;

    take_new_uuid(&mut program)?;
    write(application, &program).map_err(|error| error.to_string())
}

fn write(application: &Path, program: &[u8]) -> std::io::Result<()> {
    let executable = installed_app::program_in(application);

    for part in ["Contents/MacOS", "Contents/Resources"] {
        std::fs::create_dir_all(application.join(part))?;
    }

    std::fs::write(application.join("Contents/Info.plist"), properties())?;
    std::fs::write(application.join("Contents/Resources/FleetFrog.icns"), ICON)?;
    std::fs::write(&executable, program)?;
    std::fs::set_permissions(executable, PermissionsExt::from_mode(0o755))
}

fn properties() -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>{}</string>
  <key>CFBundleName</key>
  <string>{}</string>
  <key>CFBundleExecutable</key>
  <string>FleetFrog</string>
  <key>CFBundleIconFile</key>
  <string>FleetFrog</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>{}</string>
  <key>CFBundleVersion</key>
  <string>{AGENT_VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
"#,
        installed_app::identifier(),
        name(),
        agent_build(),
    )
}

fn take_new_uuid(program: &mut [u8]) -> Result<(), String> {
    let word = |program: &[u8], at: usize| {
        program
            .get(at..at + 4)
            .map(|bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
            .ok_or("The agent's program ends too soon")
    };

    if word(program, 0)? != MACH_O_64 {
        return Err("The agent's program isn't a 64-bit Mac program".into());
    }

    let mut at = MACH_O_HEADER;

    for _ in 0..word(program, 16)? {
        let length = word(program, at + 4)? as usize;

        if word(program, at)? == LC_UUID
            && let Some(uuid) = program.get_mut(at + 8..at + 8 + UUID_LENGTH)
        {
            uuid[UUID_LENGTH - 1] ^= APP_UUID_CHANGE;
            return Ok(());
        }

        at += length;
    }

    Err("The agent's program has no UUID".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_application_never_shares_the_agents_uuid() {
        let agent = std::fs::read(std::env::current_exe().unwrap()).unwrap();
        let mut copy = agent.clone();

        take_new_uuid(&mut copy).unwrap();

        let changes: Vec<_> = agent.iter().zip(&copy).filter(|(a, b)| a != b).collect();

        assert!(matches!(changes[..], [(before, after)] if before ^ after == APP_UUID_CHANGE));
    }
}
