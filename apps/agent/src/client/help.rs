use super::arguments::{Command, Field, commands, default_verb};
use super::page::{Page, cell, width};
use super::terminal::{Screen, Tone, plain_screen};
use crate::protocol::Tier;
use std::io::{self, Write};

const AGENT: &[(&str, &str, &str)] = &[
    ("status", "", "Check pairing and the background service"),
    (
        "pair",
        "<hub-address | pairing-string> [--insecure] [--allow <tier>]...",
        "Connect this machine to a hub",
    ),
    (
        "files",
        "[--join | --new] [--send folder] [--receive [folder]] | --code | --unlink",
        "Link this machine for encrypted file transfers or show the folders allowed here",
    ),
    ("run", "", "Run the agent in this terminal"),
    ("install", "", "Start the agent whenever you log in"),
    ("uninstall", "", "Stop and remove the background service"),
    (
        "allow",
        "<tier> [folder]",
        "Allow an action tier or resume sending sessions",
    ),
    (
        "deny",
        "<tier> [folder]",
        "Block an action tier or keep sessions here",
    ),
    #[cfg(target_os = "macos")]
    (
        "menu-bar",
        "<show | hide>",
        "Show or hide FleetFrog in the menu bar",
    ),
];

fn fitted(text: &str, screen: &Screen) -> String {
    let mut out = String::new();
    for line in text.lines() {
        let named = line
            .strip_prefix("  ")
            .and_then(|rest| rest.trim_start().split_once("  "));
        let indent = named.map_or(0, |(_, about)| line.len() - about.trim_start().len());
        if width(line) <= screen.width || indent + 10 > screen.width {
            out.push_str(line);
            out.push('\n');
            continue;
        }
        let lines = super::page::wrap(&line[indent..], screen.width - indent);
        for (at, text) in lines.iter().enumerate() {
            let before = if at == 0 {
                line[..indent].to_owned()
            } else {
                " ".repeat(indent)
            };
            out.push_str(&format!("{before}{text}\n"));
        }
    }
    out
}

fn top(out: &mut impl Write, json: bool) -> io::Result<()> {
    let mut lines = include_str!("help.txt").lines();
    let title = format!(
        "{} {}",
        lines.next().unwrap(),
        crate::version::AGENT_VERSION
    );
    let description = lines.next().unwrap();
    let screen = page_screen(json);
    let rgb = screen.truecolor;
    let colour = |pixel| match (pixel, rgb) {
        (b'g', true) => "2;120;223;62",
        (b'g', false) => "5;113",
        (_, true) => "2;7;62;48",
        (_, false) => "5;22",
    };
    if screen.accent.is_some() && screen.width >= 80 {
        let pixels: Vec<_> = include_str!("frog.txt").lines().collect();
        for (index, rows) in pixels.as_chunks::<2>().0.iter().enumerate() {
            for (a, b) in rows[0].bytes().zip(rows[1].bytes()) {
                match (a, b) {
                    (b'.', b'.') => write!(out, " ")?,
                    (b'.', b) => write!(out, "\x1b[38;{}m▄\x1b[0m", colour(b))?,
                    (a, b'.') => write!(out, "\x1b[38;{}m▀\x1b[0m", colour(a))?,
                    _ => write!(out, "\x1b[38;{};48;{}m▀\x1b[0m", colour(a), colour(b))?,
                }
            }
            match index {
                3 => writeln!(out, "   {}", screen.paint(Tone::Accent, &title))?,
                4 => writeln!(out, "   {description}")?,
                _ => writeln!(out)?,
            }
        }
    } else {
        writeln!(out, "{}", screen.paint(Tone::Accent, &title))?;
        write!(out, "{}", fitted(description, &screen))?;
    }
    let rest: Vec<_> = lines.collect();
    for line in fitted(&rest.join("\n"), &screen).lines() {
        if matches!(line, "Usage" | "Explore" | "On this machine" | "Options") {
            writeln!(out, "{}", screen.paint(Tone::Accent, line))?;
        } else if let Some((word, rest)) = line
            .strip_prefix("  ")
            .and_then(|s| s.split_once(' '))
            .filter(|(word, _)| word.starts_with(char::is_lowercase))
        {
            writeln!(out, "  {} {rest}", screen.paint(Tone::Accent, word))?;
        } else {
            writeln!(out, "{line}")?;
        }
    }
    Ok(())
}

fn about(group: &str) -> Option<&'static str> {
    include_str!("help.txt").lines().find_map(|line| {
        let (name, about) = line.trim_start().split_once(' ')?;
        (name == group && line.starts_with("  ")).then(|| about.trim_start())
    })
}

const WIDE: usize = 100;

fn page_screen(json: bool) -> Screen {
    Screen::of(&io::stdout())
        .filter(|_| !json)
        .unwrap_or_else(|| plain_screen(WIDE))
}

fn choices(page: &mut Page, rows: &[(String, String)]) {
    let widest = rows.iter().map(|(name, _)| width(name)).max().unwrap_or(0);
    let screen = page.screen.width;
    for (name, about) in rows {
        let beside = screen >= widest + 4 + 24;
        let room = if beside {
            screen - widest - 4
        } else {
            screen - 6
        };
        let lines = super::page::wrap(about, room);
        let mut lines = lines.iter();
        if beside {
            let first = lines.next().map_or("", String::as_str);
            let name = format!("{name}{}", " ".repeat(widest - width(name)));
            page.choice(&name, first);
        } else {
            page.choice(name, "");
        }
        for line in lines {
            page.line(if beside { widest + 4 } else { 6 }, &[cell(line)]);
        }
    }
}

fn placeholder(command: &Command, field: &Field) -> String {
    match (field.kind.as_str(), field.key.as_str()) {
        ("boolean", _) => String::new(),
        ("integer", _) => " <number>".into(),
        ("json" | "steps", _) => " <json>".into(),
        (_, "to") if matches!(command.name.as_str(), "files-review" | "files-send") => {
            " <machine>".into()
        }
        (_, "from" | "to" | "activeFrom" | "activeTo") => " <date>".into(),
        ("ids", _) => " <list>".into(),
        (_, "commandId" | "linkId" | "save" | "startedBy") => " <id>".into(),
        (_, "project") if field.generate => " <id>".into(),
        (_, "target") if command.name.starts_with("settings-") => " <name or ID>".into(),
        (_, "sha256") => " <path>".into(),
        (
            _,
            "project" | "machine" | "session" | "item" | "repo" | "repository" | "model" | "branch"
            | "agent" | "tool" | "program" | "folder" | "kind" | "path" | "target" | "name",
        ) => format!(" <{}>", field.flag),
        (_, "replacement") => " <item>".into(),
        _ if field.options.is_some() => " <choice>".into(),
        _ => " <text>".into(),
    }
}

fn meaning(command: &Command, field: &Field) -> &'static str {
    match (command.name.as_str(), field.key.as_str()) {
        (_, "project") if field.generate => "Choose the new project's ID",
        (_, "project") => "Name or ID",
        ("files-list" | "files-send" | "files-review", "machine") => {
            "Source machine name or ID (defaults to this machine)"
        }
        ("files-review" | "files-send", "to") => "Receiving machine name or ID",
        ("files-list" | "files-send" | "files-review", "folder") => {
            "Allowed folder to list or send from"
        }
        ("files-review" | "files-send", "destination") => {
            "Receiving folder (defaults to the first allowed folder)"
        }
        ("files-list", "receive") => "List receiving folders instead",
        (_, "machine") => "Name or ID",
        ("skills-show", "path") => "File to read (defaults to the main file)",
        ("skills-show", "version") => "Published version to read instead of the draft",
        ("skills-show", "offset") => "Where to read on from, as next gave it",
        ("skills-write" | "skills-remove" | "skills-discard", "checksum") => {
            "The item's checksum from skills show"
        }
        ("skills-write", "path") => "File in the skill (defaults to the main file)",
        ("skills-write", "text") => "Text to write instead of a local file",
        ("skills-write", "executable") => "Let agents run this file",
        ("skills-remove", "path") => "Remove only this file",
        ("skills-publish", "names") => "Comma-separated names (defaults to every change)",
        ("projects-find", "path") => "Folder to look up, as a full path",
        ("library-search" | "library-list", "query") => "Words to look for",
        ("library-search" | "library-list", "scope") => "Which list to open",
        ("library-search" | "library-list", "author") => "One entry from --scope authors as JSON",
        ("library-search" | "library-list", "pinned") => "Only show pins",
        ("library-search" | "library-list", "in") => "Folder ID to list or search inside",
        ("library-save", "in") => "Destination folder ID from library search --scope folders",
        ("library-save", "path") => {
            "Path inside the Library folder, including the filename for a file"
        }
        ("library-save", "create") => "Name of a new folder here",
        ("library-save", "description") => "What the file or new folder contains",
        ("library-save", "id") => "Update this file by name or ID",
        ("library-save", "remove") => "Comma-separated IDs to move to the Trash",
        ("library-save", "version") => "File or folder version you edited",
        ("library-save", "keepTogether") => {
            "Version the whole folder and let pages read all its files"
        }
        ("library-save", "opensTo") => "Relative path of the file to show when the folder opens",
        ("library-save" | "library-organize", "agreed") => {
            "The person agreed to a top-level folder or to Keep together"
        }
        ("library-save" | "library-organize", "note") => "What changed",
        ("library-save" | "library-comment", "app") => "Name of the app you're using",
        ("library-comment", "text") => "Comment to add or updated text",
        ("library-comment", "comment") => "Comment ID from library show --only comments",
        ("library-organize", "change") => "Reuse this ID when retrying the same change",
        ("library-organize", "preview") => "Check the changes without applying them",
        ("library-organize", "undo") => "Change ID to undo",
        ("library-organize", "steps") => "JSON array of actions to apply together",
        ("library-show", "path") => "Which file to read",
        (_, "remote") => "Git address, such as github.com/acme/shop",
        (_, "worktrees") => "Include linked worktrees",
        (_, "jira") => "Project or issue key",
        ("projects-find", "only") => "Show only project names",
        ("library-show", "only") => "Read one part without the file contents",
        ("actions-list" | "actions-run", "target") => "Repo, machine, ID or all",
        ("settings-list" | "settings-set", "target") => {
            "Machine, model, result, problem or session"
        }
        ("projects-add-reference" | "projects-edit-reference", "target") => {
            "Where it is, such as {\"_tag\":\"JiraProject\",\"site\":\"acme.atlassian.net\",\"key\":\"SHOP\"}"
        }
        ("projects-add-reference" | "projects-edit-reference", "label") => "What to call it",
        (
            "projects-add-reference"
            | "projects-edit-reference"
            | "projects-link"
            | "projects-edit-link",
            "purpose",
        ) => "What the project uses it for",
        (_, "resource") => "Which part of the service, such as a dashboard",
        (_, "environment") => "Such as Production",
        ("projects-link" | "projects-edit-link", "title") => "What to call the repo here",
        ("projects-edit-link", "key") => "Repo name or key",
        ("library-search" | "library-list" | "sessions-list" | "insights-failures", "text") => {
            "Words to look for"
        }
        ("actions-list", "before") => "Audit log page token or inclusive ISO timestamp",
        ("actions-list", "kinds") => "Comma-separated audit categories",
        ("actions-list", "userIds") => "Comma-separated user IDs",
        ("actions-list", "machineIds") => "Comma-separated machine IDs",
        ("actions-list", "repositoryKeys") => "Comma-separated repo keys",
        ("actions-list", "outcomes") => "Comma-separated run outcomes",
        (_, "before" | "after") => "Continue from an earlier page",
        ("problems-list", "problem") => "Show all updates for this problem",
        ("problems-edit-update" | "problems-delete-update", "version") => {
            "Current update version from problems --json"
        }
        ("problems-list", "status") => "Show only problems with this status",
        ("problems-list", "search") => "Search project names, titles, descriptions and workarounds",
        ("repos-pulls", "sort") => "Sort by column, updated by default",
        ("repos-pulls", "direction") => "Sort in ascending or descending order",
        ("repos-pulls", "groupByRepo") => "Keep each repo together (default true)",
        ("problems-list", "sort") => "Order by report count or last report",
        ("problems-report", "problem") => "Report this known problem again, by title or ID",
        ("problems-report", "title") => "New problem only. Name the symptom in up to 80 characters",
        ("problems-report", "description") => "When it happens, the error and any known cause",
        (_, "workaround") => "The command or step that worked",
        (_, "cost") => "What it cost you, such as two failed builds",
        (_, "note") => "What fixed it",
        (_, "title") => "Name to show in the Library",
        ("sessions-list", "folder") => "Full path to the working folder",
        (_, "folder") => "Library folder",
        ("library-edit", "pageKey") => "Set this localStorage key with --page-value",
        ("library-edit", "pageValue") => "New value for --page-key",
        (_, "renameFolder") => "New name for the whole folder",
        ("library-save", "item") => "Save a new version of this title or ID",
        (_, "item") => "Title or ID",
        (_, "replacement") => "Title or ID of the item to use instead",
        ("library-archive", "reason") => "Why it's out of date",
        (_, "session") => "Title or ID",
        (_, "repository" | "repo") => "Name or key",
        (_, "input") => "Fields as JSON, instead of field=value",
        (_, "archived") => "Look through archived items instead",
        ("alerts-list", "conditions") => "Comma-separated alert conditions",
        (_, "past") => "Include alerts that have ended",
        (_, "pinned") => "Pin it, or unpin with --pinned=false",
        (_, "limit") => "How many to show",
        ("library-storage", "all") => "Show hub totals (requires admin settings access)",
        ("library-storage", "missing") => "List missing files in your Library",
        ("library-cancel", "save") => "ID of the upload to cancel",
        ("library-restore", "trash") => "Restore an item from the Trash",
        ("library-restore", "version") => "Restore only this version from the Trash",
        ("library-trash", "version") => "Move only this version to the Trash",
        (_, "version") => "Which version (default the latest)",
        (_, "revision" | "expectedVersion") => "Stop if it has changed since this version",
        (_, "commandId" | "linkId" | "save") if field.generate => {
            "Reuse the ID from a failed try, to avoid doing it twice"
        }
        (_, "sha256") => "Find a file you have here",
        ("sessions-show", "from") => "Entry to start at",
        (_, "from" | "to") => "Day, as YYYY-MM-DD",
        (_, "timeZone") => "Such as Australia/Brisbane (default this machine's)",
        (_, "startedBy") => "Only sessions this one started, or null for top level",
        ("sessions-list", "projects") => {
            "Comma-separated project IDs, including null for unassigned"
        }
        ("sessions-list" | "alerts-list", "machines") => "Comma-separated machine IDs",
        ("sessions-list", "agents") => "Comma-separated agent names",
        (_, "activeFrom" | "activeTo") => "Day of activity, as YYYY-MM-DD",
        ("sessions-list", "lastCommand") => {
            "Find the last successful command in a project text search without --said-by or --started-by"
        }
        ("sessions-list", "counts") => {
            "Count by project, machine and agent before filtering by those fields"
        }
        ("sessions-outline", "view") => "Show the outline, edited files or usage totals",
        ("insights-show", "section") => "Show a dashboard report instead of grouped counts",
        (_, "edited") => "Sessions with a recorded edit to this file",
        (_, "saidBy") => "Who wrote the words",
        ("caches-cleanup", "stamp") => "Stamp for this cache from fleetfrog caches list",
        ("containers-logs", "lines") => "Number of recent lines, from 1 to 500 (default 100)",
        ("containers-logs", "since") => "Show lines after this ISO 8601 timestamp",
        ("containers-update", "restore") => "Request recovery using the previous container ID",
        ("containers-control" | "containers-logs" | "containers-update", "container") => {
            "Full container ID from containers list"
        }
        ("containers-cleanup", "ids") => {
            "Comma-separated IDs from containers list, or one volume name"
        }
        ("containers-control", "action") => "Action to run",
        ("containers-list" | "containers-control", "composeProject") => "Compose project name",
        ("containers-list", "status") => "Container state, unhealthy, update, used or unused",
        ("containers-list", "offset") => "Start at this result offset",
        (_, "offset") => "Where to start in a long entry",
        (_, "prompt") => "Show the steps of this prompt",
        (_, "page") => "Starts at 0",
        (_, "series") => "Add how each group changed over time",
        (_, "count") => "What to count",
        (_, "by") => "How to group",
        (_, "split") => "Split each group again",
        (_, "order") => "What to sort by",
        (_, "outcome") => "How the call ended",
        (_, "reason") => "Why the call failed",
        (_, "agent") => "Coding agent",
        (_, "kind") => "What it is",
        (_, "tool") => "Tool name",
        (_, "program") => "Program a shell command ran, such as git",
        (_, "model") => "Model name",
        (_, "branch") => "Git branch",
        (_, "name") => "Exact name",
        _ => "",
    }
}

fn detail(page: &mut Page, command: &Command) {
    let mut usage = command.name.replacen('-', " ", 1);
    for key in &command.positions {
        let field = command.fields.iter().find(|f| &f.key == key).unwrap();
        let word = command.placeholder(field);
        if command.required(field) {
            usage.push_str(&format!(" <{word}>"));
        } else {
            usage.push_str(&format!(" [{word}]"));
        }
    }
    match command.name.as_str() {
        "library-download" => usage.push_str(" [folder]"),
        "skills-write" => usage.push_str(" [file]"),
        "actions-run" => usage.push_str(" [field=value]..."),
        "settings-set" => usage.push_str(" [field=value]..."),
        _ => {}
    }
    page.title(&command.summary);
    page.heading("Usage");
    page.prose(
        2,
        Tone::Plain,
        &format!("fleetfrog {usage} [options]"),
        None,
    );
    let hint = match command.name.as_str() {
        "files-review" | "files-send" => {
            "Use fleetfrog files list to see allowed folders. Give names relative to the first folder or choose one with --folder. Updated agents include hidden and ignored files and skip .git, recognised build folders and links."
        }
        "projects-find" => "Give one clue, or none to look up the current folder.",
        "projects-show" => "Leave out the project to use the one for this folder.",
        "repos-show" => "Leave out the repo to use the one in this folder.",
        "problems-report" => "Leave out --project to use the one for this folder.",
        "problems-update" => {
            "Only post what the next agent can act on. Never post progress logs. Use problems report for a repeat."
        }
        "problems-fix" => "Give the problem's title or ID.",
        "library-download" => {
            "Saves to a new folder named after the item's ID unless you give one."
        }
        "library-edit" => "To rename a folder, give only --project, --folder and --rename-folder.",
        "library-save" => {
            "Give --in or --project for new files. Add --create for a new folder. To update a file, use --id and --version instead. With --in and --version, give one file or directory and its --path inside the folder. Use --path pages/index.html for one file. For a directory, --path . saves its contents at the root and --path pages saves them under pages. Files you leave out stay."
        }
        "library-organize" => {
            r#"Start with --preview. For example, --steps '[{"action":"move","id":"FILE_ID","in":"FOLDER_ID"}]'. Run fleetfrog guide for folder settings and access."#
        }
        "library-search" => {
            "Use --scope folders to choose a destination. Give --in a folder ID to list its contents, or add search words to look inside its subfolders."
        }
        "actions-list" => {
            "Give an action or a reading. For a pull of one repo, add machine-id=<machine> to review clean working trees."
        }
        "actions-run" => {
            "Shows what will happen and asks first unless you pass --yes or --revision."
        }
        "skills-write" => {
            "Give a local text file, or --text. Leave out --checksum only to start a new skill."
        }
        "skills-remove" | "skills-discard" => {
            "This changes the draft only. Machines keep their copy until the draft is published."
        }
        "skills-publish" => "Prints a link where the draft is reviewed and approved.",
        "settings-list" => "Leave out the area to see them all.",
        "settings-set" => "Run fleetfrog settings <area> to see its fields and values.",
        _ => "",
    };
    if !hint.is_empty() {
        page.gap();
        page.prose(0, Tone::Plain, hint, None);
    }
    for field in &command.fields {
        if command.positional(&field.key)
            && let Some(options) = &field.options
        {
            page.heading(format!("Choices for {}", field.flag));
            page.prose(2, Tone::Plain, &options.join(", "), None);
        }
    }
    let mut rows = Vec::new();
    let asks = matches!(command.name.as_str(), "actions-run" | "settings-set");
    if asks {
        rows.push(("-y, --yes".into(), "Go ahead without asking".into()));
    }
    for field in &command.fields {
        if field.hidden || command.positional(&field.key) {
            continue;
        }
        let mut about = meaning(command, field).to_owned();
        if let Some(choices) = &field.options {
            about.push_str(&format!(": {}", choices.join(", ")));
        }
        let mut hints = Vec::new();
        if field.nullable {
            hints.push("null for none".to_owned());
        }
        if let Some(most) = field.maximum.filter(|_| field.key == "limit") {
            hints.push(format!("at most {most}"));
        }
        if command.required(field) && !(command.name == "skills-write" && field.key == "text") {
            hints.push("required".into());
        }
        if !hints.is_empty() {
            about.push_str(&format!(" ({})", hints.join(", ")));
        }
        rows.push((
            format!("--{}{}", field.flag, placeholder(command, field)),
            about,
        ));
    }
    rows.push((
        "--json".into(),
        "Print JSON, which is what a pipe or script gets".into(),
    ));
    rows.push(("-h, --help".into(), "Show this help".into()));
    page.heading("Options");
    choices(page, &rows);
}

pub fn show(args: &[String], json: bool) -> io::Result<()> {
    let out = &mut io::stdout().lock();
    let mut words = args
        .iter()
        .map(String::as_str)
        .filter(|arg| !arg.starts_with('-'));
    let Some(group) = words.next() else {
        return top(out, json);
    };
    let verb = words.next();
    let screen = page_screen(json);
    let fixed = match group {
        "login" => {
            "Sign in through your browser\n\nUsage\n  fleetfrog login [hub-url] [--no-browser] [--insecure]\n\n  --no-browser  Print a link to open on another machine\n  --insecure    Allow HTTP over an encrypted network such as Tailscale\n\nSet FLEETFROG_HUB_URL to omit the address. Signing in leaves pairing alone."
        }
        "status" => {
            "Check your sign-in and this machine's pairing\n\nUsage\n  fleetfrog status [--json]"
        }
        "ssh" => {
            "Connect to a machine using OpenSSH\n\nUsage\n  fleetfrog ssh <machine>\n\nGive its label, hostname, SSH name or ID."
        }
        "logout" => "Revoke this sign-in on the hub\n\nUsage\n  fleetfrog logout",
        "mcp" => "Start the MCP server on standard input and output\n\nUsage\n  fleetfrog mcp",
        "update" => {
            "Update FleetFrog to the hub's version\n\nUsage\n  fleetfrog update [-y | --yes]"
        }
        "guide" => "Read the guide for coding agents\n\nUsage\n  fleetfrog guide [--json]",
        _ => "",
    };
    if !fixed.is_empty() {
        return write!(out, "{}", fitted(fixed, &screen));
    }
    {
        let definitions = commands();
        let mut rows = Vec::new();
        if group == "agent" {
            for &(name, usage, about) in AGENT {
                if verb == Some(name) {
                    let mut text = format!("{about}\n\nUsage\n  fleetfrog agent {name} {usage}\n");
                    if matches!(name, "allow" | "deny" | "pair") {
                        text.push_str("\nTiers\n");
                        for tier in Tier::ALL {
                            text.push_str(&format!("  {:<19}{}\n", tier.as_str(), tier.name()));
                        }
                        text.push_str("\nUse a folder with sessions, send, receive or library-folders. See fleetfrog agent files --help for setup options.\n");
                    }
                    if name == "pair" {
                        text.push_str(
                            "\nWith an address, an admin approves this machine in the browser. On a machine with no browser, use the pairing string from Fleet > Add machine.\nUse --insecure only when something else encrypts a connection that has no TLS.\n",
                        );
                    }
                    return write!(out, "{}", fitted(text.trim_end(), &screen));
                }
                rows.push((name, about));
            }
        } else {
            for command in &definitions {
                if let Some((prefix, name)) = command.name.split_once('-')
                    && prefix == group
                {
                    if verb == Some(name) {
                        let mut page = Page::new(&screen);
                        detail(&mut page, command);
                        return write!(out, "{}", page.finish());
                    }
                    if !command.hidden {
                        rows.push((name, command.summary.as_str()));
                    }
                }
            }
        }
        let default = default_verb(group);
        let Some((_, description)) = rows.iter().find(|(name, _)| *name == default) else {
            return top(out, json);
        };
        let mut page = Page::new(&screen);
        page.title(about(group).unwrap_or(description));
        page.heading("Usage");
        page.prose(
            2,
            Tone::Plain,
            &format!("fleetfrog {group} [command] [options]"),
            None,
        );
        page.heading("Commands");
        rows.sort_by_key(|(name, _)| *name != default);
        let rows: Vec<_> = rows
            .into_iter()
            .map(|(name, summary)| {
                let suffix = if name == default { " (default)" } else { "" };
                (name.to_owned(), format!("{summary}{suffix}"))
            })
            .collect();
        choices(&mut page, &rows);
        page.hint(
            "See a command's options with",
            format!("fleetfrog {group} <command> --help"),
        );
        write!(out, "{}", page.finish())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::page::{plain, width};
    use super::*;

    #[test]
    fn the_overview_wraps_beside_the_names_it_describes() {
        let shown = fitted(include_str!("help.txt"), &plain(40));
        assert!(
            shown.contains("  guide       Read the guide for coding\n              agents\n"),
            "{shown}"
        );
        assert!(shown.lines().all(|line| width(line) <= 40), "{shown}");
    }

    #[test]
    fn every_option_says_what_it_does_and_fits_a_narrow_terminal() {
        let screen = plain(40);
        for command in commands() {
            for field in command
                .fields
                .iter()
                .filter(|field| !command.positional(&field.key))
            {
                assert_ne!(
                    meaning(&command, field),
                    "",
                    "{} --{}",
                    command.name,
                    field.flag
                );
            }
            let mut page = Page::new(&screen);
            detail(&mut page, &command);
            for line in page.finish().lines() {
                assert!(width(line) <= 40, "{}: {line}", command.name);
            }
        }
    }
}
