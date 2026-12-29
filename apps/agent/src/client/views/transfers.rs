use super::{Page, Value};
use crate::client::{page::cell, values::bytes};

pub fn show(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let size = |n: &Value| n.as_f64().map(bytes);
    if let Some(files) = answer["files"].as_array() {
        for file in files {
            let replace = size(&file["previous"])
                .map(|v| format!("replaces {v}"))
                .unwrap_or_default();
            page.line(
                0,
                &[
                    cell(file["path"].as_str()?),
                    cell(size(&file["size"])?),
                    cell(replace),
                ],
            );
        }
    }
    if let Some(items) = answer["omitted"]["items"].as_array() {
        let count = answer["omitted"]["count"].as_u64()?;
        page.heading(format!("Left out {count}"));
        for item in items {
            page.line(
                0,
                &[cell(item["path"].as_str()?), cell(item["reason"].as_str()?)],
            );
        }
        if count > items.len() as u64 {
            page.heading(format!("Showing the first {} items", items.len()));
        }
    }
    let id = answer["id"].as_str().unwrap_or_default();
    match answer["_tag"].as_str()? {
        "Listed" => {
            page.heading(answer["folder"].as_str()?);
            for row in answer["entries"].as_array()? {
                page.line(
                    0,
                    &[
                        cell(row["name"].as_str()?),
                        cell(size(&row["size"]).unwrap_or_else(|| "Folder".into())),
                    ],
                );
            }
            for root in answer["roots"].as_array()? {
                page.choice("--folder", root.as_str()?);
            }
        }
        "Review" => {
            page.heading(format!(
                "{} to {} ({})",
                answer["source"].as_str()?,
                answer["destination"].as_str()?,
                size(&answer["total"])?
            ));
            page.choice("Send", &format!("fleetfrog files confirm {id}"));
        }
        "Approval" => {
            page.heading("Approve replacements in FleetFrog");
            page.link(0, answer["url"].as_str()?);
        }
        "Running" | "Reconnecting" => {
            page.heading(format!(
                "{} · {} of {}",
                answer["_tag"].as_str()?,
                size(&answer["bytes"])?,
                size(&answer["total"])?
            ));
            page.choice("Cancel", &format!("fleetfrog files cancel {id}"));
        }
        "Complete" => page.heading(format!("Sent {}", size(&answer["total"])?)),
        "Cancelling" => {
            page.heading("Cancelling transfer…");
            page.choice("Progress", &format!("fleetfrog files status {id}"));
        }
        "Cancelled" => page.heading("Transfer cancelled"),
        _ => return None,
    }
    if matches!(
        answer["_tag"].as_str()?,
        "Approval" | "Running" | "Reconnecting"
    ) {
        page.choice("Progress", &format!("fleetfrog files status {id}"));
    }
    Some(())
}
