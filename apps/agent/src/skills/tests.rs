use std::collections::BTreeMap;
use std::fs;
use std::ops::Add;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use super::install::{Home, Staging, Stopped};
use super::record::Record;
use super::sync::install;
use super::{Item, List, Report, SkillFile, State, Wanted};
use crate::test_support::Sandbox;

type Files<'a> = &'a [(&'a str, &'a str)];

struct Machine {
    home: Sandbox,
}

fn item(name: &str, files: Files) -> Item {
    let files: Vec<SkillFile> = files
        .iter()
        .map(|(path, contents)| SkillFile {
            path: (*path).into(),
            checksum: crate::sha256_hex(contents.as_bytes()),
            size: contents.len() as u64,
            executable: path.ends_with(".sh"),
        })
        .collect();

    Item {
        name: name.into(),
        checksum: crate::sha256_hex(format!("{name}{files:?}").as_bytes()),
        files,
    }
}

impl Machine {
    fn new() -> Self {
        Self {
            home: Sandbox::new(),
        }
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.home.path(relative).into()
    }

    fn write(&self, relative: &str, contents: &str) {
        let path = self.path(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    fn read(&self, relative: &str) -> Option<String> {
        fs::read_to_string(self.path(relative)).ok()
    }

    fn record(&self) -> Record {
        Record::load(self.home.path("skills.json"))
    }

    fn staged(&self, skills: &[(&str, Files)]) -> Staging {
        let items: Vec<Item> = skills
            .iter()
            .map(|(name, files)| item(name, files))
            .collect();
        let files = || items.iter().flat_map(|item| &item.files);
        let contents = skills.iter().flat_map(|(_, files)| files.iter());
        let staging = Staging::open(&Home(&self.path("")), files()).unwrap();

        for (file, (_, contents)) in files().zip(contents) {
            if staging.downloaded(file).unwrap().is_some() {
                staging.append(file, contents.as_bytes()).unwrap();
                assert_eq!(staging.downloaded(file).unwrap(), None);
            }
        }

        staging
    }

    fn sync(&self, skills: &[(&str, Files)]) -> Report {
        self.sync_with(skills, self.staged(skills))
    }

    fn sync_with(&self, skills: &[(&str, Files)], staging: Staging) -> Report {
        let list = List {
            wanted: Wanted {
                version: 1,
                checksum: "a".repeat(64),
            },
            items: skills
                .iter()
                .map(|(name, files)| item(name, files))
                .collect(),
        };
        let codex: Vec<_> = [self.path(".codex"), self.path(".codex-work")]
            .into_iter()
            .filter(|home| home.is_dir())
            .collect();

        install(&self.path(""), &list, Ok(staging), &codex, self.record())
    }

    fn nothing_staged(&self) -> Staging {
        Staging::open(&Home(&self.path("")), std::iter::empty()).unwrap()
    }

    fn states(&self, skills: &[(&str, Files)]) -> BTreeMap<String, State> {
        self.sync(skills)
            .items
            .into_iter()
            .map(|item| (item.name, item.state))
            .collect()
    }
}

const ONE: Files = &[
    ("SKILL.md", "one"),
    ("scripts/cut.sh", "#!/bin/sh"),
    ("old/notes.md", "notes"),
];
const TWO: Files = &[
    ("SKILL.md", "two"),
    ("scripts/cut.sh", "#!/bin/sh\necho"),
    ("new/tips.md", "tips"),
];

#[test]
fn installs_updates_and_removes_a_skill_without_touching_what_scripts_left() {
    let machine = Machine::new();

    assert_eq!(machine.states(&[("prune", ONE)])["prune"], State::Installed);
    let script = machine.path(".agents/skills/prune/scripts/cut.sh");
    assert_eq!(
        fs::metadata(&script).unwrap().permissions().mode() & 0o100,
        0o100
    );
    assert_eq!(
        machine.read(".claude/skills/prune/SKILL.md").as_deref(),
        Some("one")
    );

    machine.write(".agents/skills/prune/settings.json", "{}");
    machine.write(".agents/skills/prune/scripts/__pycache__/cut.pyc", "cache");
    let report = machine.sync(&[("prune", TWO)]);
    assert_eq!(report.items[0].state, State::Installed);
    assert_eq!(report.items[0].extras, ["settings.json"]);
    assert_eq!(
        machine.read(".agents/skills/prune/SKILL.md").as_deref(),
        Some("two")
    );
    assert!(!machine.path(".agents/skills/prune/old").exists());
    assert!(!machine.path(".agents/.fleetfrog").exists());

    machine.sync(&[]);
    assert_eq!(
        machine
            .read(".agents/skills/prune/settings.json")
            .as_deref(),
        Some("{}")
    );
    assert!(!machine.path(".agents/skills/prune/SKILL.md").exists());
    assert!(!machine.path(".agents/skills/prune/scripts").exists());
}

#[test]
fn removing_an_untouched_skill_removes_its_folder_and_link() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE), ("graft", ONE)]);
    machine.sync(&[("graft", ONE)]);

    assert!(!machine.path(".agents/skills/prune").exists());
    assert!(!machine.path(".claude/skills/prune").is_symlink());
    assert!(machine.path(".claude/skills/graft").is_symlink());
}

#[test]
fn leaves_everything_it_did_not_install() {
    let machine = Machine::new();
    machine.write(".agents/skills/prune/SKILL.md", "mine");
    machine.write(".agents/skills/water/SKILL.md", "also mine");
    machine.write("checkout/graft/SKILL.md", "one");
    symlink(
        machine.path("checkout/graft"),
        machine.path(".agents/skills/graft"),
    )
    .unwrap();
    let before = fs::read_link(machine.path(".agents/skills/graft")).unwrap();

    for skills in [
        &[("prune", ONE), ("graft", TWO), ("weed", ONE)][..],
        &[("weed", ONE)],
    ] {
        machine.sync(skills);
        assert_eq!(
            machine.read(".agents/skills/prune/SKILL.md").as_deref(),
            Some("mine")
        );
        assert_eq!(
            machine.read(".agents/skills/water/SKILL.md").as_deref(),
            Some("also mine")
        );
        assert_eq!(
            machine.read("checkout/graft/SKILL.md").as_deref(),
            Some("one")
        );
        assert_eq!(
            fs::read_link(machine.path(".agents/skills/graft")).unwrap(),
            before
        );
    }

    let states = machine.states(&[("prune", ONE), ("graft", TWO), ("weed", ONE)]);
    assert_eq!(
        states["prune"],
        State::InTheWay {
            paths: vec!["~/.agents/skills/prune".into()]
        }
    );
    assert_eq!(
        states["graft"],
        State::InTheWay {
            paths: vec!["~/.agents/skills/graft".into()]
        }
    );
    assert_eq!(states["weed"], State::Installed);
}

#[test]
fn never_writes_through_a_link_inside_or_above_a_skill() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE), ("CLAUDE.md", &[("CLAUDE.md", "one")])]);
    fs::create_dir(machine.path("checkout")).unwrap();
    machine.write("checkout/cut.sh", "#!/bin/sh");
    fs::set_permissions(
        machine.path("checkout/cut.sh"),
        fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    fs::remove_dir_all(machine.path(".agents/skills/prune/scripts")).unwrap();
    symlink(
        machine.path("checkout"),
        machine.path(".agents/skills/prune/scripts"),
    )
    .unwrap();
    machine.write("checkout/CLAUDE.md", "one");
    fs::remove_file(machine.path(".claude/CLAUDE.md")).unwrap();
    symlink(
        machine.path("checkout/CLAUDE.md"),
        machine.path(".claude/CLAUDE.md"),
    )
    .unwrap();

    let states = machine.states(&[("prune", TWO), ("CLAUDE.md", &[("CLAUDE.md", "two")])]);
    assert_eq!(
        states["prune"],
        State::Edited {
            files: vec!["scripts/cut.sh".into()]
        }
    );
    assert_eq!(
        states["CLAUDE.md"],
        State::Edited {
            files: vec!["CLAUDE.md".into()]
        }
    );
    machine.sync(&[]);
    assert_eq!(
        machine.read("checkout/cut.sh").as_deref(),
        Some("#!/bin/sh")
    );
    assert_eq!(machine.read("checkout/CLAUDE.md").as_deref(), Some("one"));
}

#[test]
fn an_edit_holds_back_updates_until_the_set_has_the_same_files() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE)]);
    machine.write(".agents/skills/prune/SKILL.md", "my edit");
    fs::remove_file(machine.path(".agents/skills/prune/old/notes.md")).unwrap();

    let report = machine.sync(&[("prune", TWO)]);
    assert_eq!(
        report.items[0].state,
        State::Edited {
            files: vec!["SKILL.md".into()]
        }
    );
    assert_eq!(report.items[0].installed, Some(item("prune", ONE).checksum));
    assert_eq!(
        machine
            .read(".agents/skills/prune/scripts/cut.sh")
            .as_deref(),
        Some("#!/bin/sh")
    );

    let with_edit: Files = &[("SKILL.md", "my edit"), ("scripts/cut.sh", "#!/bin/sh")];
    assert_eq!(
        machine.states(&[("prune", with_edit)])["prune"],
        State::Installed
    );
    assert_eq!(machine.states(&[("prune", TWO)])["prune"], State::Installed);
}

#[test]
fn an_edited_skill_that_leaves_the_set_stays() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE)]);
    machine.write(".agents/skills/prune/SKILL.md", "my edit");
    machine.sync(&[]);

    assert_eq!(
        machine.read(".agents/skills/prune/SKILL.md").as_deref(),
        Some("my edit")
    );
    assert!(machine.path(".claude/skills/prune").is_symlink());
    assert!(machine.record().names().is_empty());
}

#[test]
fn a_new_file_waits_for_one_a_script_left_at_the_same_path() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE)]);
    machine.write(".agents/skills/prune/new/tips.md", "a script wrote this");

    assert_eq!(
        machine.states(&[("prune", TWO)])["prune"],
        State::InTheWay {
            paths: vec!["~/.agents/skills/prune/new/tips.md".into()]
        }
    );
    assert_eq!(
        machine.read(".agents/skills/prune/SKILL.md").as_deref(),
        Some("one")
    );
    fs::remove_file(machine.path(".agents/skills/prune/new/tips.md")).unwrap();
    assert_eq!(machine.states(&[("prune", TWO)])["prune"], State::Installed);
}

#[test]
fn a_deleted_skill_comes_back_and_identical_files_count_as_installed() {
    let machine = Machine::new();
    machine.write(".agents/AGENTS.md", "be kind");
    let instructions: Files = &[("AGENTS.md", "be kind")];
    let skills = &[("prune", ONE), ("AGENTS.md", instructions)];

    assert_eq!(machine.states(skills)["AGENTS.md"], State::Installed);
    fs::remove_dir_all(machine.path(".agents/skills/prune")).unwrap();
    fs::remove_file(machine.path(".agents/AGENTS.md")).unwrap();
    assert!(
        machine
            .states(skills)
            .values()
            .all(|state| *state == State::Installed)
    );
    assert_eq!(
        machine.read(".agents/AGENTS.md").as_deref(),
        Some("be kind")
    );
    assert!(machine.path(".agents/skills/prune/SKILL.md").exists());
}

fn copy_folder(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();

    for entry in fs::read_dir(from).unwrap().flatten() {
        let target = to.join(entry.file_name());

        let kind = entry.file_type().unwrap();

        if kind.is_symlink() {
            symlink(fs::read_link(entry.path()).unwrap(), target).unwrap();
        } else if kind.is_dir() {
            copy_folder(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), target).unwrap();
        }
    }
}

#[test]
fn finishes_an_update_that_stopped_at_any_file() {
    let file = |files: Files, path: &str| {
        files
            .iter()
            .find(|(name, _)| *name == path)
            .map(|(_, contents)| (*contents).to_string())
    };
    let paths = ["SKILL.md", "scripts/cut.sh", "old/notes.md", "new/tips.md"];
    let finished = Machine::new();
    finished.sync(&[("prune", TWO)]);

    for changed in 0..1 << paths.len() {
        let machine = Machine::new();
        machine.sync(&[("prune", ONE)]);
        machine.record().start(&item("prune", TWO)).unwrap();

        for (index, path) in paths.iter().enumerate() {
            if changed & (1 << index) == 0 {
                continue;
            }
            let on_disk = format!(".agents/skills/prune/{path}");
            match file(TWO, path) {
                Some(contents) => machine.write(&on_disk, &contents),
                None => fs::remove_file(machine.path(&on_disk)).unwrap(),
            }
        }

        let three: Files = &[("SKILL.md", "three")];
        let other = Machine::new();
        copy_folder(&machine.path(""), &other.path(""));

        assert_eq!(machine.states(&[("prune", TWO)])["prune"], State::Installed);
        assert_eq!(other.states(&[("prune", three)])["prune"], State::Installed);

        for path in paths {
            let on_disk = format!(".agents/skills/prune/{path}");
            assert_eq!(machine.read(&on_disk), finished.read(&on_disk), "{path}");
            assert_eq!(other.read(&on_disk), file(three, path), "{path}");
        }
    }
}

#[test]
fn files_can_change_case_or_swap_places_with_a_folder() {
    let machine = Machine::new();
    let versions: [Files; 3] = [
        &[
            ("SKILL.md", "one"),
            ("Notes.md", "same"),
            ("tools", "a file"),
        ],
        &[
            ("SKILL.md", "one"),
            ("notes.md", "same"),
            ("tools/saw.md", "saw"),
        ],
        &[("SKILL.md", "one"), ("tools", "a file again")],
    ];

    for files in versions {
        assert_eq!(
            machine.states(&[("prune", files)])["prune"],
            State::Installed
        );

        for (path, contents) in files {
            assert_eq!(
                machine
                    .read(&format!(".agents/skills/prune/{path}"))
                    .as_deref(),
                Some(*contents)
            );
        }
    }
}

#[test]
fn finishes_a_swap_between_a_file_and_a_folder_that_stopped_part_way() {
    let file: Files = &[("SKILL.md", "one"), ("tools", "a file")];
    let folder: Files = &[("SKILL.md", "two"), ("tools/saw.md", "saw")];

    for (from, to) in [(file, folder), (folder, file)] {
        let machine = Machine::new();
        machine.sync(&[("prune", from)]);
        machine.record().start(&item("prune", to)).unwrap();

        let old = machine.path(".agents/skills/prune").join(from[1].0);
        fs::remove_file(old).unwrap();
        let _ = fs::remove_dir(machine.path(".agents/skills/prune/tools"));
        machine.write(&format!(".agents/skills/prune/{}", to[1].0), to[1].1);

        let leaving = Machine::new();
        copy_folder(&machine.path(""), &leaving.path(""));

        assert_eq!(machine.states(&[("prune", to)])["prune"], State::Installed);

        for (path, contents) in to {
            assert_eq!(
                machine
                    .read(&format!(".agents/skills/prune/{path}"))
                    .as_deref(),
                Some(*contents)
            );
        }

        leaving.sync(&[]);
        assert!(!leaving.path(".agents/skills/prune").exists());
    }
}

#[test]
fn a_folder_with_other_files_in_it_is_not_replaced_by_a_file() {
    let machine = Machine::new();
    let folder: Files = &[("SKILL.md", "one"), ("tools/saw.md", "saw")];
    let file: Files = &[("SKILL.md", "one"), ("tools", "a file")];
    machine.sync(&[("prune", folder)]);
    machine.write(".agents/skills/prune/tools/mine.txt", "mine");

    assert_eq!(
        machine.states(&[("prune", file)])["prune"],
        State::InTheWay {
            paths: vec!["~/.agents/skills/prune/tools".into()]
        }
    );
    assert_eq!(
        machine
            .read(".agents/skills/prune/tools/mine.txt")
            .as_deref(),
        Some("mine")
    );

    fs::remove_dir_all(machine.path(".agents/skills/prune/tools")).unwrap();
    assert_eq!(
        machine.states(&[("prune", file)])["prune"],
        State::Installed
    );
}

#[test]
fn an_edit_saved_while_an_update_is_under_way_is_kept() {
    let stopped_by = |change: (&str, &str)| {
        let machine = Machine::new();
        machine.sync(&[("prune", ONE)]);
        let staging = machine.staged(&[("prune", TWO)]);
        machine.write(&format!(".agents/skills/prune/{}", change.0), change.1);

        let stopped = Home(&machine.path(""))
            .update(&item("prune", TWO), &[item("prune", ONE)], &staging)
            .err();
        drop(staging);

        assert_eq!(
            machine
                .read(&format!(".agents/skills/prune/{}", change.0))
                .as_deref(),
            Some(change.1)
        );
        (stopped, machine.states(&[("prune", TWO)]).remove("prune"))
    };
    let edited = |path: &str| {
        Some(State::Edited {
            files: vec![path.into()],
        })
    };

    let (stopped, state) = stopped_by(("old/notes.md", "my notes"));
    assert!(matches!(stopped, Some(Stopped::Edited(path)) if path == "old/notes.md"));
    assert_eq!(state, edited("old/notes.md"));

    let (stopped, state) = stopped_by(("scripts/cut.sh", "my edit"));
    assert!(matches!(stopped, Some(Stopped::Edited(path)) if path == "scripts/cut.sh"));
    assert_eq!(state, edited("scripts/cut.sh"));

    let (stopped, state) = stopped_by(("new/tips.md", "mine"));
    assert!(matches!(stopped, Some(Stopped::InTheWay(path)) if path.ends_with("new/tips.md")));
    assert_eq!(
        state,
        Some(State::InTheWay {
            paths: vec!["~/.agents/skills/prune/new/tips.md".into()]
        })
    );
}

#[test]
fn an_update_changes_nothing_until_every_file_is_ready() {
    let machine = Machine::new();

    let report = machine.sync_with(&[("prune", ONE)], machine.nothing_staged());
    assert!(matches!(report.items[0].state, State::Failed { .. }));
    assert_eq!(report.items[0].installed, None);
    assert!(!machine.path(".agents/skills/prune").exists());
    assert!(!machine.path(".claude/skills/prune").is_symlink());

    machine.sync(&[("prune", ONE)]);
    let only_the_skill_file: Files = &[("SKILL.md", "two")];
    let report = machine.sync_with(
        &[("prune", TWO)],
        machine.staged(&[("x", only_the_skill_file)]),
    );
    assert!(matches!(report.items[0].state, State::Failed { .. }));
    assert_eq!(report.items[0].installed, None);

    for (path, contents) in ONE {
        assert_eq!(
            machine
                .read(&format!(".agents/skills/prune/{path}"))
                .as_deref(),
            Some(*contents)
        );
    }

    assert_eq!(machine.states(&[("prune", TWO)])["prune"], State::Installed);
}

#[test]
fn an_update_can_only_remove_files() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE)]);
    let fewer: Files = &ONE[..2];

    assert_eq!(
        machine.states(&[("prune", fewer)])["prune"],
        State::Installed
    );
    assert!(!machine.path(".agents/skills/prune/old").exists());
}

#[test]
fn a_skill_comes_back_into_a_folder_that_only_holds_what_was_left_behind() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE)]);
    machine.write(".agents/skills/prune/.DS_Store", "finder");
    machine.write(".agents/skills/prune/scripts/out.log", "log");
    machine.sync(&[]);
    assert!(!machine.path(".agents/skills/prune/SKILL.md").exists());

    let report = machine.sync(&[("prune", ONE)]);
    assert_eq!(report.items[0].state, State::Installed);
    assert_eq!(report.items[0].extras, ["scripts/out.log"]);
    assert_eq!(
        machine.read(".agents/skills/prune/SKILL.md").as_deref(),
        Some("one")
    );
    assert_eq!(
        machine
            .read(".agents/skills/prune/scripts/out.log")
            .as_deref(),
        Some("log")
    );
}

#[test]
fn does_not_list_files_behind_a_link_that_replaced_a_skill() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE)]);
    fs::create_dir(machine.path("checkout")).unwrap();
    fs::rename(
        machine.path(".agents/skills/prune"),
        machine.path("checkout/prune"),
    )
    .unwrap();
    machine.write("checkout/prune/private.txt", "mine");
    symlink(
        machine.path("checkout/prune"),
        machine.path(".agents/skills/prune"),
    )
    .unwrap();

    let report = machine.sync(&[("prune", ONE)]);
    assert_eq!(
        report.items[0].state,
        State::InTheWay {
            paths: vec!["~/.agents/skills/prune".into()]
        }
    );
    assert!(report.items[0].extras.is_empty());
}

#[test]
fn keeps_finished_and_partial_downloads_until_they_are_not_needed() {
    let machine = Machine::new();
    let home = machine.path("");
    let wanted = item("prune", ONE);
    let (skill, script) = (&wanted.files[0], &wanted.files[1]);

    let staging = Staging::open(&Home(&home), &wanted.files).unwrap();
    assert_eq!(staging.downloaded(script).unwrap(), Some(0));
    staging.append(script, b"#!/b").unwrap();
    drop(staging);

    let staging = Staging::open(&Home(&home), &wanted.files).unwrap();
    assert_eq!(staging.downloaded(script).unwrap(), Some(4));
    staging.append(script, b"in/sh").unwrap();
    assert_eq!(staging.downloaded(script).unwrap(), None);

    assert_eq!(staging.downloaded(skill).unwrap(), Some(0));
    staging.append(skill, b"two").unwrap();
    assert!(staging.downloaded(skill).is_err());
    assert_eq!(staging.downloaded(skill).unwrap(), Some(0));
    drop(staging);

    let staging = Staging::open(&Home(&home), [script]).unwrap();
    assert_eq!(staging.downloaded(script).unwrap(), None);
    drop(staging);

    drop(machine.nothing_staged());
    let kept = machine.path(&crate::instance::named(".agents/.fleetfrog"));
    assert_eq!(fs::read_dir(kept).unwrap().count(), 0);
}

#[test]
fn a_first_install_that_stops_part_way_is_finished_or_removed() {
    let stopped = || {
        let machine = Machine::new();
        let scripts = machine.path(".agents/skills/prune/scripts");
        fs::create_dir_all(&scripts).unwrap();
        fs::set_permissions(&scripts, fs::Permissions::from_mode(0o555)).unwrap();

        let report = machine.sync(&[("prune", ONE)]);
        fs::set_permissions(&scripts, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(matches!(report.items[0].state, State::Failed { .. }));
        assert_eq!(report.items[0].installed, None);
        assert_eq!(
            machine.read(".agents/skills/prune/SKILL.md").as_deref(),
            Some("one")
        );
        machine
    };

    let finished = stopped();
    assert_eq!(
        finished.states(&[("prune", ONE)])["prune"],
        State::Installed
    );
    assert!(
        finished
            .path(".agents/skills/prune/scripts/cut.sh")
            .exists()
    );

    let removed = stopped();
    removed.sync(&[]);
    assert!(!removed.path(".agents/skills/prune").exists());
}

#[test]
fn a_skill_folder_swapped_for_a_link_during_an_update_is_left_alone() {
    let machine = Machine::new();
    machine.sync(&[("prune", ONE)]);
    let staging = machine.staged(&[("prune", TWO)]);
    fs::create_dir(machine.path("checkout")).unwrap();
    fs::rename(
        machine.path(".agents/skills/prune"),
        machine.path("checkout/prune"),
    )
    .unwrap();
    symlink(
        machine.path("checkout/prune"),
        machine.path(".agents/skills/prune"),
    )
    .unwrap();

    let stopped = Home(&machine.path(""))
        .update(&item("prune", TWO), &[item("prune", ONE)], &staging)
        .err();

    assert!(matches!(stopped, Some(Stopped::InTheWay(_))));

    for (path, contents) in ONE {
        assert_eq!(
            machine.read(&format!("checkout/prune/{path}")).as_deref(),
            Some(*contents)
        );
    }
}

#[test]
fn a_file_that_differs_only_by_case_is_not_replaced_when_it_is_a_separate_file() {
    let machine = Machine::new();
    let upper: Files = &[("SKILL.md", "one"), ("Notes.md", "same")];
    let lower: Files = &[("SKILL.md", "one"), ("notes.md", "changed")];
    machine.sync(&[("prune", upper)]);

    if machine.path(".agents/skills/prune/notes.md").exists() {
        return;
    }

    machine.write(".agents/skills/prune/notes.md", "same");
    assert_eq!(
        machine.states(&[("prune", lower)])["prune"],
        State::InTheWay {
            paths: vec!["~/.agents/skills/prune/notes.md".into()]
        }
    );
    machine.sync(&[]);
    assert_eq!(
        machine.read(".agents/skills/prune/notes.md").as_deref(),
        Some("same")
    );
    assert!(!machine.path(".agents/skills/prune/Notes.md").exists());
}

#[test]
fn staging_never_deletes_or_writes_through_a_link() {
    let machine = Machine::new();
    let home = machine.path("");
    let staging_folder = crate::instance::named(".agents/.fleetfrog");
    machine.write("elsewhere/prepared/notes", "mine");
    fs::create_dir(machine.path(".agents")).unwrap();
    symlink(machine.path("elsewhere"), machine.path(&staging_folder)).unwrap();

    assert!(Staging::open(&Home(&home), std::iter::empty()).is_err());
    assert_eq!(
        machine.read("elsewhere/prepared/notes").as_deref(),
        Some("mine")
    );

    fs::remove_file(machine.path(&staging_folder)).unwrap();
    let wanted = item("prune", ONE);
    let skill = &wanted.files[0];
    let staging = Staging::open(&Home(&home), &wanted.files).unwrap();
    assert_eq!(staging.downloaded(skill).unwrap(), Some(0));

    let partial = machine.path(&format!("{staging_folder}/{}.part", skill.checksum));
    fs::remove_file(&partial).unwrap();
    symlink(machine.path("elsewhere/prepared/notes"), &partial).unwrap();
    assert!(staging.append(skill, b"one").is_err());
    assert!(staging.downloaded(skill).is_err());
    assert_eq!(
        machine.read("elsewhere/prepared/notes").as_deref(),
        Some("mine")
    );
}

#[test]
fn a_file_larger_than_the_list_says_is_not_installed() {
    let machine = Machine::new();
    let files: Files = &[("SKILL.md", "one"), ("copy.md", "one")];
    let staging = machine.staged(&[("prune", files)]);
    let mut wanted = item("prune", files);
    wanted.files[1].size = 0;

    let stopped = Home(&machine.path("")).update(&wanted, &[], &staging).err();

    assert!(matches!(stopped, Some(Stopped::Failed(_))));
    assert!(!machine.path(".agents/skills/prune").exists());

    machine.sync(&[("prune", &files[..1])]);
    let again = Home(&machine.path(""))
        .update(
            &wanted,
            &[item("prune", &files[..1])],
            &machine.staged(&[("prune", files)]),
        )
        .err();

    assert!(matches!(again, Some(Stopped::Failed(_))));
    assert!(!machine.path(".agents/skills/prune/copy.md").exists());
}

#[test]
fn a_skill_that_never_finished_installing_is_not_linked() {
    let machine = Machine::new();
    machine.sync_with(&[("prune", ONE)], machine.nothing_staged());
    machine.write(".agents/skills/prune/SKILL.md", "mine");

    let report = machine.sync(&[("prune", ONE)]);
    assert!(!matches!(report.items[0].state, State::Installed));
    assert!(!machine.path(".claude/skills/prune").is_symlink());
    assert_eq!(
        machine.read(".agents/skills/prune/SKILL.md").as_deref(),
        Some("mine")
    );
}

#[test]
fn links_each_codex_home_and_says_what_codex_reads_instead() {
    let machine = Machine::new();
    fs::create_dir(machine.path(".codex")).unwrap();
    machine.write(".codex-work/AGENTS.md", "mine");
    machine.write(".codex/AGENTS.override.md", "read this instead");
    let instructions: Files = &[("AGENTS.md", "be kind")];

    let report = machine.sync(&[("AGENTS.md", instructions)]);
    assert_eq!(report.items[0].unlinked, ["~/.codex-work/AGENTS.md"]);
    assert_eq!(report.overrides, ["~/.codex/AGENTS.override.md"]);
    assert_eq!(machine.read(".codex/AGENTS.md").as_deref(), Some("be kind"));
    assert_eq!(
        machine.read(".codex-work/AGENTS.md").as_deref(),
        Some("mine")
    );

    machine.sync(&[]);
    assert!(!machine.path(".codex/AGENTS.md").is_symlink());
    assert_eq!(
        machine.read(".codex-work/AGENTS.md").as_deref(),
        Some("mine")
    );
}

#[test]
fn a_claude_folder_that_already_shares_the_skills_needs_no_links() {
    let machine = Machine::new();
    fs::create_dir_all(machine.path(".agents/skills")).unwrap();
    fs::create_dir(machine.path(".claude")).unwrap();
    symlink(
        machine.path(".agents/skills"),
        machine.path(".claude/skills"),
    )
    .unwrap();

    let report = machine.sync(&[("prune", ONE)]);
    assert!(report.items[0].unlinked.is_empty());
    machine.sync(&[]);
    assert!(!machine.path(".agents/skills/prune").exists());
}

#[test]
fn refuses_a_list_that_reaches_outside_the_skills_folders() {
    let list = |name: &str, files: Files| List {
        wanted: Wanted {
            version: 1,
            checksum: "a".repeat(64),
        },
        items: vec![item(name, files)],
    };

    assert!(list("prune", ONE).is_safe());
    assert!(list("AGENTS.md", &[("AGENTS.md", "")]).is_safe());
    assert!(list("prune", &[("notes: a draft.md", "")]).is_safe());
    assert!(list("prune", &[(&"a/".repeat(70).add("b"), "")]).is_safe());

    let sized = |skills: usize| {
        let mut list = list("prune", ONE);
        list.items = (0..skills)
            .map(|number| {
                let mut item = item(&format!("prune-{number}"), ONE);
                item.files[0].size = 16 * 1024 * 1024 - 100;
                item
            })
            .collect();
        list
    };
    assert!(sized(4).is_safe());
    assert!(!sized(5).is_safe());

    for (name, path) in [
        ("../prune", "SKILL.md"),
        (".ssh", "config"),
        ("prune/../../x", "SKILL.md"),
        ("prune", "../SKILL.md"),
        ("prune", "/etc/passwd"),
        ("prune", ".git/hooks/post-checkout"),
        ("prune", ""),
        ("AGENTS.md", "CLAUDE.md"),
        ("", "SKILL.md"),
    ] {
        assert!(!list(name, &[(path, "")]).is_safe(), "{name} {path}");
    }
}
