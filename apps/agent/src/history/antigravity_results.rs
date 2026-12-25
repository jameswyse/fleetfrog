use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Call {
    id: String,
    name: String,
    reply: u64,
    result_step: u64,
    last_result_step: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Early<T> {
    step: u64,
    kind: String,
    result: T,
}

pub(super) struct Made {
    pub id: String,
    pub name: String,
    pub place: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Results<T> {
    calls: Vec<Call>,
    replied: Option<u64>,
    early: Vec<Early<T>>,
}

impl<T> Default for Results<T> {
    fn default() -> Self {
        Self {
            calls: Vec::new(),
            replied: None,
            early: Vec::new(),
        }
    }
}

fn is_result_of(kind: &str, name: &str) -> bool {
    match kind {
        "LIST_DIRECTORY" => name == "list_dir",
        "CODE_ACTION" => [
            "write_to_file",
            "replace_file_content",
            "multi_replace_file_content",
            "write_file",
            "edit_file",
        ]
        .contains(&name),
        _ => kind.eq_ignore_ascii_case(name),
    }
}

impl<T> Results<T> {
    fn claim(&mut self, step: u64, kind: &str, belongs: impl Fn(&Call) -> bool) -> Option<String> {
        let (_, place) = self
            .calls
            .iter()
            .enumerate()
            .filter(|(_, call)| belongs(call))
            .map(|(place, call)| (is_result_of(kind, &call.name), place, call))
            .filter(|(is_same_kind, _, call)| *is_same_kind || call.result_step <= step)
            .map(|(is_same_kind, place, call)| {
                ((!is_same_kind, call.result_step != step, place), place)
            })
            .min()?;

        Some(self.calls.remove(place).id)
    }

    pub(super) fn receive(
        &mut self,
        step: u64,
        kind: &str,
        result: T,
    ) -> Option<(Option<String>, T)> {
        let call = self.claim(step, kind, |call| {
            (call.reply + 1..=call.last_result_step).contains(&step)
        });

        if call.is_none() && self.replied.is_none_or(|replied| replied < step) {
            self.early.push(Early {
                step,
                kind: kind.to_owned(),
                result,
            });
            return None;
        }
        Some((call, result))
    }

    pub(super) fn settle_before(&mut self, step: u64) -> Vec<(Option<String>, T)> {
        self.early.sort_by_key(|early| early.step);

        let later = self.early.partition_point(|early| early.step < step);
        let settled: Vec<_> = self.early.drain(..later).collect();
        let replied = self.replied;

        settled
            .into_iter()
            .map(|early| {
                let call = self.claim(early.step, &early.kind, |call| Some(call.reply) == replied);

                (call, early.result)
            })
            .collect()
    }

    pub(super) fn reply(
        &mut self,
        step: u64,
        requested: usize,
        made: impl IntoIterator<Item = Made>,
    ) -> Vec<(Option<String>, T)> {
        self.replied = Some(step);
        self.calls.extend(made.into_iter().map(|call| Call {
            id: call.id,
            name: call.name,
            reply: step,
            result_step: step + 1 + call.place,
            last_result_step: step + requested as u64,
        }));
        self.settle_before(u64::MAX)
    }
}
