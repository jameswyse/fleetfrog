use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, de::DeserializeOwned};
use tokio::sync::OnceCell;

use crate::git::{CheckoutLocation, RepositoryRefs};
use crate::paths;
use crate::process::run_tool;
use crate::protocol::{
    Count, GitStatus, GithubState, Head, MergedPullRequest, Placement, PullRequest,
    RepositoryIdentity, Worktree,
};
use crate::time::Utc;

const QUERY: &str = "query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name target { oid } }
    ...OpenPulls
    merged: pullRequests(states: MERGED, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { number url headRefName headRefOid isCrossRepository headRepositoryOwner { login } }
    }
  }
  rateLimit { limit remaining }
}";

const NEXT_PAGE: &str = "query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) { ...OpenPulls }
  rateLimit { limit remaining }
}";

const OPEN_PULLS: &str = "fragment OpenPulls on Repository {
  pullRequests(states: OPEN, first: 100, after: $endCursor, orderBy: { field: UPDATED_AT, direction: DESC }) {
    pageInfo { hasNextPage endCursor }
    nodes { number title url headRefName isDraft isCrossRepository headRepositoryOwner { login } }
  }
}";

#[derive(Deserialize)]
struct Login {
    login: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenNode {
    number: Count,
    title: String,
    url: String,
    head_ref_name: String,
    is_draft: bool,
    is_cross_repository: bool,
    // Null when the fork that opened the pull request has been deleted.
    head_repository_owner: Option<Login>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MergedNode {
    number: Count,
    url: String,
    head_ref_name: String,
    head_ref_oid: String,
    is_cross_repository: bool,
    head_repository_owner: Option<Login>,
}

#[derive(Deserialize)]
struct Nodes<T> {
    nodes: Vec<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    end_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenPage {
    nodes: Vec<OpenNode>,
    page_info: Option<PageInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenPulls {
    pull_requests: OpenPage,
}

#[derive(Deserialize)]
struct Target {
    oid: String,
}

#[derive(Deserialize)]
struct DefaultBranchRef {
    name: String,
    target: Target,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repository {
    default_branch_ref: DefaultBranchRef,
    pull_requests: OpenPage,
    merged: Nodes<MergedNode>,
}

#[derive(Deserialize)]
struct RateLimit {
    limit: Count,
    remaining: Count,
}

impl RateLimit {
    fn is_near(&self) -> bool {
        self.remaining < self.limit / 5
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Data<Repository> {
    repository: Repository,
    rate_limit: Option<RateLimit>,
}

#[derive(Deserialize)]
struct Response<Repository> {
    data: Data<Repository>,
}

#[derive(Clone)]
struct OpenPull {
    pull: PullRequest,
    can_match_branch: bool,
}

struct RemoteState {
    default_branch: String,
    remote_sha: String,
    pull_requests: Vec<OpenPull>,
    merged_pull_requests: Vec<MergedPullRequest>,
    checked_at: Utc,
}

/// The first retry after GitHub fails to return a repository. Each failure in a row doubles it, up
/// to the GitHub interval, so a brief outage clears quickly and a repository we can't see is asked
/// about rarely.
const FIRST_RETRY: Duration = Duration::from_secs(60);

fn retry_delay(failures: u32, maximum_age: Duration) -> Duration {
    FIRST_RETRY
        .saturating_mul(2u32.saturating_pow(failures.saturating_sub(1)))
        .min(maximum_age)
}

const SHORTEST_IN_USE_PAUSE: Duration = Duration::from_secs(120);
const IN_USE_PAUSE_PER_REPOSITORY: Duration = Duration::from_secs(10);

pub fn pause_while_in_use(repositories: usize) -> Duration {
    let repositories = u32::try_from(repositories).unwrap_or(u32::MAX);

    IN_USE_PAUSE_PER_REPOSITORY
        .saturating_mul(repositories)
        .max(SHORTEST_IN_USE_PAUSE)
}

fn is_within(since: Utc, now: Utc, lifetime: Duration) -> bool {
    ((now.millis() - since.millis()).max(0) as u128) < lifetime.as_millis()
}

#[derive(Clone)]
enum Reading {
    Read {
        state: Arc<RemoteState>,
        asked_at: Utc,
        limited: bool,
    },
    Unavailable {
        error: String,
        failures: u32,
        checked_at: Utc,
    },
}

impl Reading {
    fn is_fresh(&self, now: Utc, maximum_age: Duration) -> bool {
        let (checked_at, lifetime) = match self {
            Reading::Read {
                asked_at,
                limited: true,
                ..
            } => (*asked_at, maximum_age),
            Reading::Read { state, .. } => (state.checked_at, maximum_age),
            Reading::Unavailable {
                failures,
                checked_at,
                ..
            } => (*checked_at, retry_delay(*failures, maximum_age)),
        };

        is_within(checked_at, now, lifetime)
    }
}

impl From<RemoteState> for Reading {
    fn from(state: RemoteState) -> Reading {
        let asked_at = state.checked_at;

        Reading::Read {
            state: Arc::new(state),
            asked_at,
            limited: false,
        }
    }
}

pub fn github_repository(identity: &RepositoryIdentity) -> Option<(&str, &str)> {
    let RepositoryIdentity::Remote { host, path } = identity else {
        return None;
    };
    let (owner, name) = path.split_once('/')?;

    (host == "github.com" && !owner.is_empty() && !name.is_empty() && !name.contains('/'))
        .then_some((owner, name))
}

pub fn local_branch_names(status: &GitStatus) -> Vec<String> {
    let mut names: Vec<String> = status
        .branches
        .items
        .iter()
        .map(|branch| branch.name.clone())
        .collect();

    if let Head::Branch { name, .. } = &status.head
        && !names.contains(name)
    {
        names.push(name.clone());
    }

    names
}

#[derive(Default)]
pub struct GithubScan {
    readings: Mutex<HashMap<String, Arc<OnceCell<Reading>>>>,
}

impl GithubScan {
    async fn read(
        &self,
        key: &str,
        load: impl Future<Output = Reading>,
    ) -> Option<Arc<RemoteState>> {
        let reading = self
            .readings
            .lock()
            .unwrap()
            .entry(key.to_owned())
            .or_default()
            .clone();

        match reading.get_or_init(|| load).await {
            Reading::Read { state, .. } => Some(state.clone()),
            Reading::Unavailable { .. } => None,
        }
    }
}

pub struct GithubReader {
    /// The signed-in GitHub user, whose fork's pull requests also count as this repository's.
    login: String,
    cache: Mutex<HashMap<String, Reading>>,
    near_limit: AtomicBool,
}

impl GithubReader {
    pub fn new(login: String) -> GithubReader {
        GithubReader {
            login,
            cache: Mutex::new(HashMap::new()),
            near_limit: AtomicBool::new(false),
        }
    }

    async fn fetch(&self, owner: &str, name: &str) -> Result<RemoteState, String> {
        let mut repository = self.fetch_page::<Repository>(owner, name, None).await?;
        self.complete_open_pulls(&mut repository.pull_requests, |cursor| async move {
            self.fetch_page::<OpenPulls>(owner, name, Some(&cursor))
                .await
                .map(|rest| rest.pull_requests)
        })
        .await?;
        Ok(self.remote_state(repository))
    }

    async fn fetch_page<T: DeserializeOwned>(
        &self,
        owner: &str,
        name: &str,
        after: Option<&str>,
    ) -> Result<T, String> {
        let selection = if after.is_some() { NEXT_PAGE } else { QUERY };
        let query = format!("query={selection} {OPEN_PULLS}");
        let owner = format!("owner={owner}");
        let name = format!("name={name}");
        let mut args = vec!["api", "graphql", "-f", &query, "-f", &owner, "-f", &name];
        let cursor = after.map(|after| format!("endCursor={after}"));
        if let Some(cursor) = &cursor {
            args.extend(["-f", cursor.as_str()]);
        }

        let output = run_tool("gh", &paths::home(), &args)
            .await
            .map_err(|error| self.note_failure(error.message))?;
        self.parse_response(&output)
    }

    async fn complete_open_pulls<F>(
        &self,
        page: &mut OpenPage,
        mut read: impl FnMut(String) -> F,
    ) -> Result<(), String>
    where
        F: Future<Output = Result<OpenPage, String>> + Send,
    {
        let mut cursors = HashSet::new();
        let mut seen: HashSet<_> = page.nodes.iter().map(|node| node.number).collect();

        while let Some(info) = page.page_info.take().filter(|info| info.has_next_page) {
            if self.near_limit.load(Ordering::Relaxed) {
                return Err("GitHub's rate limit is too low to finish reading open pulls.".into());
            }
            let cursor = info
                .end_cursor
                .filter(|cursor| cursors.insert(cursor.clone()))
                .ok_or("GitHub didn't return a new page cursor.")?;
            let next = read(cursor).await?;
            page.nodes.extend(
                next.nodes
                    .into_iter()
                    .filter(|node| seen.insert(node.number)),
            );
            page.page_info = next.page_info;
        }

        Ok(())
    }

    fn note_failure(&self, error: String) -> String {
        if error.contains("rate limit") {
            self.near_limit.store(true, Ordering::Relaxed);
        }

        error
    }

    fn parse_response<T: DeserializeOwned>(&self, output: &str) -> Result<T, String> {
        let Data {
            repository,
            rate_limit,
        } = serde_json::from_str::<Response<T>>(output)
            .map_err(|error| error.to_string())?
            .data;

        self.near_limit.store(
            rate_limit.is_some_and(|limit| limit.is_near()),
            Ordering::Relaxed,
        );

        Ok(repository)
    }

    fn remote_state(&self, repository: Repository) -> RemoteState {
        // A fork's `main` is not the local `main`, so only branches pushed here or to our fork match.
        let ours = |cross: bool, owner: &Option<Login>| {
            !cross
                || owner
                    .as_ref()
                    .is_some_and(|owner| owner.login == self.login)
        };

        RemoteState {
            default_branch: repository.default_branch_ref.name,
            remote_sha: repository.default_branch_ref.target.oid,
            pull_requests: repository
                .pull_requests
                .nodes
                .into_iter()
                .map(|node| OpenPull {
                    can_match_branch: ours(node.is_cross_repository, &node.head_repository_owner),
                    pull: PullRequest {
                        number: node.number,
                        title: node.title,
                        url: node.url,
                        branch: node.head_ref_name,
                        draft: node.is_draft,
                    },
                })
                .collect(),
            merged_pull_requests: repository
                .merged
                .nodes
                .into_iter()
                .filter(|node| ours(node.is_cross_repository, &node.head_repository_owner))
                .map(|node| MergedPullRequest {
                    number: node.number,
                    url: node.url,
                    branch: node.head_ref_name,
                    sha: node.head_ref_oid,
                })
                .collect(),
            checked_at: Utc::now(),
        }
    }

    fn begin_refresh(
        &self,
        key: &str,
        now: Utc,
        pause: Duration,
        maximum_age: Duration,
    ) -> Option<Utc> {
        if self.near_limit.load(Ordering::Relaxed) {
            return None;
        }

        match self.cache.lock().unwrap().get_mut(key) {
            Some(Reading::Read {
                state, asked_at, ..
            }) if !is_within(*asked_at, now, pause)
                && is_within(state.checked_at, now, maximum_age) =>
            {
                *asked_at = now;

                Some(state.checked_at)
            }
            _ => None,
        }
    }

    fn finish_refresh(&self, key: &str, replaces: Utc, refreshed: RemoteState) {
        if let Some(reading) = self.cache.lock().unwrap().get_mut(key)
            && matches!(reading, Reading::Read { state, .. } if state.checked_at == replaces)
        {
            *reading = refreshed.into();
        }
    }

    pub async fn refresh(
        &self,
        identity: &RepositoryIdentity,
        pause: Duration,
        maximum_age: Duration,
    ) {
        let Some((owner, name)) = github_repository(identity) else {
            return;
        };
        let key = identity.key();

        if let Some(replaces) = self.begin_refresh(&key, Utc::now(), pause, maximum_age)
            && let Ok(refreshed) = self.fetch(owner, name).await
        {
            self.finish_refresh(&key, replaces, refreshed);
        }
    }

    /// Returns None for repositories not hosted on GitHub or when GitHub cannot be reached.
    pub async fn read(
        &self,
        scan: &GithubScan,
        location: &CheckoutLocation,
        local_branches: &[String],
        refs: &RepositoryRefs,
        maximum_age: Duration,
    ) -> Option<GithubState> {
        let (owner, name) = github_repository(&location.identity)?;
        let key = location.identity.key();
        let remote = scan
            .read(&key, self.read_remote(&key, owner, name, maximum_age))
            .await?;
        let tracking_sha = refs.remote_commit(&remote.default_branch);

        let report_unmatched = matches!(location.worktree, Worktree::Main)
            && matches!(location.placement, Placement::Repositories);

        Some(remote.for_checkout(tracking_sha, local_branches, report_unmatched))
    }

    async fn read_remote(
        &self,
        key: &str,
        owner: &str,
        name: &str,
        maximum_age: Duration,
    ) -> Reading {
        let previous = self.cache.lock().unwrap().get(key).cloned();
        match previous {
            Some(reading) if reading.is_fresh(Utc::now(), maximum_age) => reading,
            _ => {
                let reading = match (self.fetch(owner, name).await, previous) {
                    (Ok(state), previous) => {
                        if let Some(Reading::Unavailable { .. }) = previous {
                            crate::log::info(&format!(
                                "GitHub state for {owner}/{name} is available again"
                            ));
                        }

                        Reading::from(state)
                    }
                    (Err(error), Some(Reading::Read { state, .. }))
                        if error.contains("rate limit") =>
                    {
                        Reading::Read {
                            state,
                            asked_at: Utc::now(),
                            limited: true,
                        }
                    }
                    (Err(error), previous) => {
                        let (failures, repeated) = match &previous {
                            Some(Reading::Unavailable {
                                error: last,
                                failures,
                                ..
                            }) => (failures + 1, *last == error),
                            _ => (1, false),
                        };

                        if !repeated {
                            crate::log::warning(
                                &format!("GitHub state unavailable for {owner}/{name}"),
                                &error,
                            );
                        }

                        Reading::Unavailable {
                            error,
                            failures,
                            checked_at: Utc::now(),
                        }
                    }
                };

                self.cache
                    .lock()
                    .unwrap()
                    .insert(key.to_owned(), reading.clone());
                reading
            }
        }
    }
}

impl RemoteState {
    fn for_checkout(
        &self,
        tracking_sha: Option<String>,
        local_branches: &[String],
        report_unmatched: bool,
    ) -> GithubState {
        let branches: HashSet<&String> = local_branches.iter().collect();
        let mut pull_requests = Vec::new();
        let mut unmatched_pull_requests = report_unmatched.then(Vec::new);

        for open in &self.pull_requests {
            if open.can_match_branch && branches.contains(&open.pull.branch) {
                pull_requests.push(open.pull.clone());
            } else if let Some(unmatched) = &mut unmatched_pull_requests {
                unmatched.push(open.pull.clone());
            }
        }

        if let Some(unmatched) = &mut unmatched_pull_requests {
            unmatched.sort_unstable_by_key(|pull| std::cmp::Reverse(pull.number));
        }

        GithubState {
            default_branch: self.default_branch.clone(),
            remote_sha: self.remote_sha.clone(),
            tracking_sha,
            pull_requests,
            unmatched_pull_requests,
            merged_pull_requests: self
                .merged_pull_requests
                .iter()
                .filter(|pull| branches.contains(&pull.branch))
                .cloned()
                .collect(),
            checked_at: self.checked_at,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const INTERVAL: Duration = Duration::from_secs(900);

    #[tokio::test]
    async fn concurrent_worktrees_share_one_github_read_per_scan() {
        let scan = GithubScan::default();
        let load = async || {
            tokio::task::yield_now().await;
            Reading::from(RemoteState {
                default_branch: "main".into(),
                remote_sha: "tip".into(),
                pull_requests: Vec::new(),
                merged_pull_requests: Vec::new(),
                checked_at: Utc::now(),
            })
        };

        let (main, linked, other) = tokio::join!(
            scan.read("tree", load()),
            scan.read("tree", load()),
            scan.read("shed", load())
        );
        let main = main.unwrap();
        assert!(Arc::ptr_eq(&main, &linked.unwrap()));
        assert!(!Arc::ptr_eq(&main, &other.unwrap()));
    }

    #[test]
    fn retries_less_often_after_each_failure_up_to_the_interval() {
        let delays: Vec<u64> = (1..=6)
            .map(|failures| retry_delay(failures, INTERVAL).as_secs())
            .collect();

        assert_eq!(delays, [60, 120, 240, 480, 900, 900]);
        assert_eq!(retry_delay(40, INTERVAL), INTERVAL);
        assert_eq!(retry_delay(1, Duration::ZERO), Duration::ZERO);
    }

    #[test]
    fn asks_less_often_about_repositories_in_use_when_there_are_many() {
        let pauses = [0, 1, 12, 30, 300].map(|count| pause_while_in_use(count).as_secs());

        assert_eq!(pauses, [120, 120, 120, 300, 3_000]);
    }

    #[test]
    fn a_refresh_waits_after_each_attempt_and_leaves_overdue_and_newer_answers_alone() {
        const KEY: &str = "remote:github.com/acme/orchard";
        let pause = Duration::from_secs(120);
        let at = |seconds: i64| Utc::from_millis(seconds * 1_000);
        let answer = |sha: &str, checked_at| RemoteState {
            default_branch: "main".into(),
            remote_sha: sha.into(),
            pull_requests: Vec::new(),
            merged_pull_requests: Vec::new(),
            checked_at,
        };
        let reader = GithubReader::new("dev".into());
        let held = || match &reader.cache.lock().unwrap()[KEY] {
            Reading::Read { state, .. } => state.remote_sha.clone(),
            Reading::Unavailable { error, .. } => error.clone(),
        };
        let begin = |seconds| reader.begin_refresh(KEY, at(seconds), pause, INTERVAL);
        let hold = |reading| {
            reader.cache.lock().unwrap().insert(KEY.into(), reading);
        };

        assert_eq!(begin(0), None);
        hold(answer("first", at(0)).into());
        assert_eq!(begin(119), None);
        assert_eq!(begin(120), Some(at(0)));
        assert_eq!(begin(239), None);
        assert_eq!(begin(240), Some(at(0)));
        assert_eq!(held(), "first");

        reader.finish_refresh(KEY, at(0), answer("second", at(241)));
        assert_eq!(held(), "second");
        assert_eq!(begin(360), None);
        assert_eq!(begin(361), Some(at(241)));
        assert_eq!(begin(1_140), Some(at(241)));
        assert_eq!(begin(1_270), None);
        assert!(!reader.cache.lock().unwrap()[KEY].is_fresh(at(1_270), INTERVAL));

        hold(answer("rescanned", at(362)).into());
        reader.finish_refresh(KEY, at(241), answer("older", at(363)));
        assert_eq!(held(), "rescanned");

        hold(Reading::Unavailable {
            error: "offline".into(),
            failures: 1,
            checked_at: at(364),
        });
        assert_eq!(begin(9_000), None);
    }

    #[test]
    fn leaves_a_fifth_of_the_accounts_limit_for_other_tools() {
        const KEY: &str = "remote:github.com/acme/orchard";
        let reader = GithubReader::new("dev".into());
        let refreshes_with = |remaining: Count| {
            let response = format!(
                r#"{{"data":{{
                    "repository":{{
                        "defaultBranchRef":{{"name":"main","target":{{"oid":"tip"}}}},
                        "pullRequests":{{"nodes":[]}},
                        "merged":{{"nodes":[]}}
                    }},
                    "rateLimit":{{"limit":5000,"remaining":{remaining}}}
                }}}}"#
            );
            let state = reader.remote_state(reader.parse_response(&response).unwrap());
            let checked_at = state.checked_at;

            reader
                .cache
                .lock()
                .unwrap()
                .insert(KEY.into(), state.into());
            reader
                .begin_refresh(KEY, checked_at, Duration::ZERO, INTERVAL)
                .is_some()
        };

        assert!(!refreshes_with(999));
        assert!(refreshes_with(1_000));

        let refreshes_after = |error: &str| {
            reader.note_failure(error.into());
            reader
                .begin_refresh(KEY, Utc::now(), Duration::ZERO, INTERVAL)
                .is_some()
        };

        assert!(refreshes_after("error connecting to api.github.com"));
        assert!(!refreshes_after(
            "gh: API rate limit already exceeded for user ID 1."
        ));
        assert!(refreshes_with(5_000));
    }

    #[tokio::test]
    async fn reads_later_open_pulls_and_keeps_the_first_sighting_of_each() {
        let reader = GithubReader::new("dev".into());
        let node = |number| OpenNode {
            number,
            title: format!("Pull {number}"),
            url: "https://example.test/pull".into(),
            head_ref_name: "feature".into(),
            is_draft: false,
            is_cross_repository: false,
            head_repository_owner: None,
        };
        let mut first = OpenPage {
            nodes: (1..=100).map(node).collect(),
            page_info: Some(PageInfo {
                has_next_page: true,
                end_cursor: Some("next page".into()),
            }),
        };

        reader
            .complete_open_pulls(&mut first, |cursor| async move {
                assert_eq!(cursor, "next page");
                Ok(OpenPage {
                    nodes: vec![node(100), node(101)],
                    page_info: Some(PageInfo {
                        has_next_page: false,
                        end_cursor: None,
                    }),
                })
            })
            .await
            .unwrap();

        assert_eq!(first.nodes.len(), 101);
        assert_eq!(first.nodes.last().unwrap().number, 101);
    }

    #[tokio::test]
    async fn a_low_allowance_refuses_to_publish_an_unfinished_open_pull_list() {
        let reader = GithubReader::new("dev".into());
        reader.near_limit.store(true, Ordering::Relaxed);
        let next = |has_next_page| OpenPage {
            nodes: Vec::new(),
            page_info: Some(PageInfo {
                has_next_page,
                end_cursor: Some("next".into()),
            }),
        };

        assert!(
            reader
                .complete_open_pulls(&mut next(true), |_| async { panic!("read more pulls") })
                .await
                .is_err()
        );
        assert!(
            reader
                .complete_open_pulls(&mut next(false), |_| async { panic!("read more pulls") })
                .await
                .is_ok()
        );
    }

    #[test]
    fn matches_local_branches_to_pulls_here_and_in_the_signed_in_users_fork() {
        let reader = GithubReader::new("dev".into());
        let response = r#"{"data":{"repository":{
            "defaultBranchRef":{"name":"trunk","target":{"oid":"new"}},
            "pullRequests":{"nodes":[
                {"number":1,"title":"Same repo","url":"url1","headRefName":"feature","isDraft":true,"isCrossRepository":false},
                {"number":2,"title":"Other fork","url":"url2","headRefName":"feature","isDraft":false,"isCrossRepository":true,"headRepositoryOwner":{"login":"other"}},
                {"number":3,"title":"Remote only","url":"url3","headRefName":"other","isDraft":false,"isCrossRepository":false}
            ]},
            "merged":{"nodes":[
                {"number":4,"url":"url4","headRefName":"feature","headRefOid":"merged","isCrossRepository":true,"headRepositoryOwner":{"login":"dev"}},
                {"number":5,"url":"url5","headRefName":"feature","headRefOid":"deleted","isCrossRepository":true,"headRepositoryOwner":null},
                {"number":6,"url":"url6","headRefName":"other","headRefOid":"other","isCrossRepository":false}
            ]}
        }}}"#;
        let remote = reader.remote_state(reader.parse_response(response).unwrap());
        let linked = remote.for_checkout(None, &["feature".into()], false);
        assert!(linked.unmatched_pull_requests.is_none());

        let state = remote.for_checkout(Some("old".into()), &["feature".into()], true);
        let unmatched = state.unmatched_pull_requests.as_ref().unwrap();
        assert_eq!(
            unmatched.iter().map(|pull| pull.number).collect::<Vec<_>>(),
            [3, 2]
        );
        assert_eq!(state.default_branch, "trunk");
        assert_eq!(state.remote_sha, "new");
        assert_eq!(state.tracking_sha.as_deref(), Some("old"));
        assert_eq!(
            state.pull_requests,
            [PullRequest {
                number: 1,
                title: "Same repo".into(),
                url: "url1".into(),
                branch: "feature".into(),
                draft: true
            }]
        );
        assert_eq!(
            state.merged_pull_requests,
            [MergedPullRequest {
                number: 4,
                url: "url4".into(),
                branch: "feature".into(),
                sha: "merged".into()
            }]
        );
        assert!(
            reader
                .parse_response::<Repository>(r#"{"data":{"repository":null}}"#)
                .is_err()
        );
    }
}
