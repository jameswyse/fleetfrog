use std::collections::{HashMap, HashSet};
use std::time::Duration;

use tokio::time::Instant;

use super::sources::{Listing, SessionKey};
use crate::protocol::{HistoryTool, Recording};

const ASKS_PER_WAIT: u32 = 6;
const MOST_PER_REPORT: usize = 256;

pub struct Found {
    keys: HashSet<SessionKey>,
    whole: HashSet<HistoryTool>,
    unread: HashSet<HistoryTool>,
}

impl Found {
    pub fn in_listing(listing: &Listing) -> Self {
        Self {
            keys: listing.files.iter().map(|file| file.key.clone()).collect(),
            whole: listing.whole.clone(),
            unread: listing.unread.clone(),
        }
    }

    pub fn searched_everywhere_for(&self, tool: HistoryTool) -> bool {
        self.whole.contains(&tool)
    }

    pub fn could_not_read_a_folder_of(&self, tool: HistoryTool) -> bool {
        self.unread.contains(&tool)
    }
}

#[derive(Default)]
pub struct Missing {
    since: HashMap<SessionKey, Instant>,
    asked_at: Option<Instant>,
    said_unread: HashSet<HistoryTool>,
}

impl Missing {
    pub fn needs_listing(&self, wait: Duration, now: Instant) -> bool {
        !self.since.is_empty() || self.is_time_to_ask(wait, now)
    }

    pub fn is_time_to_ask(&self, wait: Duration, now: Instant) -> bool {
        self.asked_at
            .is_none_or(|asked_at| now.duration_since(asked_at) >= wait / ASKS_PER_WAIT)
    }

    pub fn is_first_unread(&mut self, tool: HistoryTool) -> bool {
        self.said_unread.insert(tool)
    }

    pub fn asked(&mut self, now: Instant) {
        self.asked_at = Some(now);
    }

    pub fn forget_found(&mut self, found: &Found) {
        self.since.retain(|key, _| !found.keys.contains(key));
    }

    pub fn gone(&self, tool: HistoryTool, wait: Duration, now: Instant) -> Vec<Recording> {
        self.since
            .iter()
            .filter(|(key, since)| key.tool == tool && now.duration_since(**since) >= wait)
            .map(|(key, _)| key.recording.clone())
            .take(MOST_PER_REPORT)
            .collect()
    }

    pub fn watch(
        &mut self,
        tool: HistoryTool,
        awaited: Vec<Recording>,
        found: &Found,
        now: Instant,
    ) {
        let absent: HashSet<SessionKey> = awaited
            .into_iter()
            .map(|recording| SessionKey { tool, recording })
            .filter(|key| !found.keys.contains(key))
            .collect();

        self.since
            .retain(|key, _| key.tool != tool || absent.contains(key));

        for key in absent {
            self.since.entry(key).or_insert(now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WAIT: Duration = Duration::from_secs(3600);

    fn recording(session: &str) -> Recording {
        Recording {
            session: session.into(),
            subagent: None,
        }
    }

    fn found(sessions: &[&str]) -> Found {
        Found {
            keys: sessions
                .iter()
                .map(|session| SessionKey {
                    tool: HistoryTool::ClaudeCode,
                    recording: recording(session),
                })
                .collect(),
            whole: HashSet::from([HistoryTool::ClaudeCode]),
            unread: HashSet::new(),
        }
    }

    fn gone(missing: &Missing, now: Instant) -> Vec<Recording> {
        missing.gone(HistoryTool::ClaudeCode, WAIT, now)
    }

    #[test]
    fn a_session_is_gone_once_its_file_has_been_absent_for_the_whole_wait() {
        let start = Instant::now();
        let mut missing = Missing::default();

        missing.watch(
            HistoryTool::ClaudeCode,
            vec![recording("pear"), recording("plum")],
            &found(&["plum"]),
            start,
        );
        assert!(gone(&missing, start + WAIT - Duration::from_secs(1)).is_empty());
        assert_eq!(gone(&missing, start + WAIT), [recording("pear")]);
        assert!(
            missing
                .gone(HistoryTool::Codex, WAIT, start + WAIT)
                .is_empty()
        );
    }

    #[test]
    fn a_file_that_comes_back_starts_the_wait_again() {
        let start = Instant::now();
        let later = start + WAIT / 2;
        let mut missing = Missing::default();
        let awaited = || vec![recording("pear")];

        missing.asked(start);
        missing.watch(HistoryTool::ClaudeCode, awaited(), &found(&[]), start);
        assert!(missing.needs_listing(WAIT, start));
        missing.forget_found(&found(&["pear"]));
        assert!(!missing.needs_listing(WAIT, start));

        missing.watch(HistoryTool::ClaudeCode, awaited(), &found(&[]), later);
        assert!(gone(&missing, start + WAIT).is_empty());
        assert_eq!(gone(&missing, later + WAIT), [recording("pear")]);
    }

    #[test]
    fn asking_again_keeps_the_time_a_file_was_first_absent() {
        let start = Instant::now();
        let mut missing = Missing::default();
        let awaited = || vec![recording("pear")];

        missing.watch(HistoryTool::ClaudeCode, awaited(), &found(&[]), start);
        missing.watch(
            HistoryTool::ClaudeCode,
            awaited(),
            &found(&[]),
            start + WAIT / 2,
        );
        assert_eq!(gone(&missing, start + WAIT), [recording("pear")]);

        missing.watch(HistoryTool::ClaudeCode, vec![], &found(&[]), start + WAIT);
        assert!(gone(&missing, start + WAIT).is_empty());
    }

    #[test]
    fn the_hub_is_asked_six_times_during_the_wait() {
        let start = Instant::now();
        let mut missing = Missing::default();

        assert!(missing.is_time_to_ask(WAIT, start));
        missing.asked(start);
        assert!(!missing.needs_listing(WAIT, start + Duration::from_secs(599)));
        assert!(missing.is_time_to_ask(WAIT, start + Duration::from_secs(600)));
    }
}
