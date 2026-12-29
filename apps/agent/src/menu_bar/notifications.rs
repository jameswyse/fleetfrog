use std::cell::Cell;
use std::collections::BTreeSet;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, ProtocolObject};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSString, ns_string};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationRequest, UNNotificationSettings, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};

use super::messages::{Alert, Event, Snapshot};

pub const MOST_SHOWN_SEPARATELY: usize = 3;

static PROMPT_WAITS: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, PartialEq)]
struct Message {
    id: String,
    title: String,
    body: String,
    address: Option<String>,
    alerts: Vec<String>,
}

fn messages(alerts: &[&Alert], dashboard: Option<&str>) -> Vec<Message> {
    if alerts.len() > MOST_SHOWN_SEPARATELY {
        let titles: Vec<_> = alerts.iter().map(|alert| alert.title.as_str()).collect();

        return vec![Message {
            id: alerts[0].id.clone(),
            title: format!("{} new alerts", alerts.len()),
            body: titles.join("\n"),
            address: dashboard
                .map(|dashboard| format!("{}/alerts", dashboard.trim_end_matches('/'))),
            alerts: alerts.iter().map(|alert| alert.id.clone()).collect(),
        }];
    }

    alerts
        .iter()
        .map(|alert| Message {
            id: alert.id.clone(),
            title: alert.title.clone(),
            body: alert.detail.clone(),
            address: alert.address.clone(),
            alerts: vec![alert.id.clone()],
        })
        .collect()
}

pub struct Opened {
    pub address: Option<String>,
    pub alerts: Vec<String>,
}

pub fn read(notification: &UNNotification) -> Option<Opened> {
    let info = notification.request().content().userInfo();
    let text = |value: Option<Retained<AnyObject>>| {
        value.and_then(|value| value.downcast::<NSString>().ok())
    };

    Some(Opened {
        address: text(info.objectForKey(ns_string!("address"))).map(|address| address.to_string()),
        alerts: text(info.objectForKey(ns_string!("alerts")))?
            .to_string()
            .split(' ')
            .map(String::from)
            .collect(),
    })
}

#[derive(Default)]
struct Known {
    active: Option<BTreeSet<String>>,
    taken: BTreeSet<String>,
}

impl Known {
    fn replace_active(&mut self, alerts: &[Alert]) -> bool {
        let active: BTreeSet<_> = alerts.iter().map(|alert| alert.id.clone()).collect();

        self.taken.retain(|alert| active.contains(alert));
        self.active.replace(active.clone()) != Some(active)
    }

    fn take_new(&mut self, alerts: &[Alert]) -> Vec<Alert> {
        alerts
            .iter()
            .filter(|alert| alert.notify && self.taken.insert(alert.id.clone()))
            .cloned()
            .collect()
    }

    fn still_active<'a>(&self, alerts: &'a [Alert]) -> Vec<&'a Alert> {
        alerts
            .iter()
            .filter(|alert| self.taken.contains(&alert.id))
            .collect()
    }

    fn try_again(&mut self, alerts: &[String]) {
        self.taken.retain(|alert| !alerts.contains(alert));
    }
}

#[derive(Default)]
pub struct Notifications {
    on: Cell<bool>,
    known: Arc<Mutex<Known>>,
}

pub fn answer_clicks(delegate: &ProtocolObject<dyn UNUserNotificationCenterDelegate>) {
    UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(delegate));
}

impl Notifications {
    pub fn follow(&self, snapshot: &Snapshot, report: fn(Event)) {
        let was_on = self.on.replace(snapshot.notifications);

        if snapshot.notifications && !was_on {
            PROMPT_WAITS.store(true, Ordering::Relaxed);
            ask(|_| PROMPT_WAITS.store(false, Ordering::Relaxed));
        }

        if !snapshot.notifications {
            self.known.lock().unwrap().taken.clear();
        }

        let Some(alerts) = &snapshot.alerts else {
            return;
        };
        let (changed, new) = {
            let mut known = self.known.lock().unwrap();

            (known.replace_active(alerts), known.take_new(alerts))
        };

        if changed {
            withdraw_ended(alerts.iter().map(|alert| alert.id.clone()).collect());
        }

        if !new.is_empty() {
            show(new, snapshot.dashboard.clone(), self.known.clone(), report);
        }
    }
}

fn ask(then: impl Fn(bool) + 'static) {
    let answered = RcBlock::new(move |allowed: Bool, error: *mut NSError| {
        if let Some(error) = unsafe { error.as_ref() } {
            crate::log::warning("macOS doesn't allow notifications", error);
        }

        then(allowed.as_bool());
    });

    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert,
            &answered,
        );
}

pub fn read_blocked(then: impl Fn(bool) + 'static) {
    let read = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        let denied =
            unsafe { settings.as_ref() }.authorizationStatus() == UNAuthorizationStatus::Denied;

        then(denied && !PROMPT_WAITS.load(Ordering::Relaxed));
    });

    UNUserNotificationCenter::currentNotificationCenter()
        .getNotificationSettingsWithCompletionHandler(&read);
}

fn show(
    alerts: Vec<Alert>,
    dashboard: Option<String>,
    known: Arc<Mutex<Known>>,
    report: fn(Event),
) {
    ask(move |allowed| {
        if allowed {
            let active = known.lock().unwrap().still_active(&alerts);

            for message in messages(&active, dashboard.as_deref()) {
                let known = known.clone();
                let alerts = message.alerts.clone();

                add(&message, move |shown| {
                    if shown {
                        report(Event::Notified(alerts.clone()));
                    } else {
                        known.lock().unwrap().try_again(&alerts);
                    }
                });
            }
            return;
        }

        let known = known.clone();
        let alerts: Vec<_> = alerts.iter().map(|alert| alert.id.clone()).collect();

        read_blocked(move |blocked| {
            if blocked {
                report(Event::Notified(alerts.clone()));
            } else {
                known.lock().unwrap().try_again(&alerts);
            }
        });
    });
}

fn add(message: &Message, then: impl Fn(bool) + 'static) {
    let content = UNMutableNotificationContent::new();
    let mut keys = vec![ns_string!("alerts")];
    let mut values = vec![NSString::from_str(&message.alerts.join(" "))];

    if let Some(address) = &message.address {
        keys.push(ns_string!("address"));
        values.push(NSString::from_str(address));
    }

    let info = NSDictionary::from_retained_objects(&keys, &values);

    content.setTitle(&NSString::from_str(&message.title));
    content.setBody(&NSString::from_str(&message.body));
    content.setThreadIdentifier(ns_string!("alerts"));
    unsafe { content.setUserInfo(info.cast_unchecked()) };

    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&message.id),
        &content,
        None,
    );
    let added = RcBlock::new(move |error: *mut NSError| {
        let error = unsafe { error.as_ref() };

        if let Some(error) = error {
            crate::log::error("macOS refused a notification", error);
        }

        then(error.is_none());
    });

    UNUserNotificationCenter::currentNotificationCenter()
        .addNotificationRequest_withCompletionHandler(&request, Some(&added));
}

fn withdraw_ended(active: BTreeSet<String>) {
    let delivered = RcBlock::new(move |delivered: NonNull<NSArray<UNNotification>>| {
        let ended: Vec<_> = unsafe { delivered.as_ref() }
            .iter()
            .filter(|notification| {
                read(notification)
                    .is_some_and(|opened| opened.alerts.iter().all(|alert| !active.contains(alert)))
            })
            .map(|notification| notification.request().identifier())
            .collect();

        if !ended.is_empty() {
            UNUserNotificationCenter::currentNotificationCenter()
                .removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&ended));
        }
    });

    UNUserNotificationCenter::currentNotificationCenter()
        .getDeliveredNotificationsWithCompletionHandler(&delivered);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alert(id: &str) -> Alert {
        Alert {
            id: id.into(),
            title: format!("{id} is offline"),
            detail: "No contact with its agent".into(),
            address: Some(format!("https://frogs.example.test/alerts?alert={id}")),
            notify: true,
        }
    }

    #[test]
    fn many_new_alerts_become_one_notification() {
        let alerts: Vec<_> = ["cedar", "maple", "birch", "aspen"].map(alert).into();
        let three: Vec<_> = alerts.iter().take(3).collect();
        let four: Vec<_> = alerts.iter().collect();

        assert_eq!(messages(&three, None).len(), 3);

        let [message] = &messages(&four, Some("https://frogs.example.test/"))[..] else {
            panic!("expected one notification");
        };

        assert_eq!(message.title, "4 new alerts");
        assert_eq!(
            message.address.as_deref(),
            Some("https://frogs.example.test/alerts")
        );
        assert_eq!(message.alerts, ["cedar", "maple", "birch", "aspen"]);
    }

    #[test]
    fn a_refused_notification_is_tried_again() {
        let mut known = Known::default();
        let alerts = [alert("cedar")];

        known.replace_active(&alerts);
        assert_eq!(known.take_new(&alerts), alerts);
        assert!(known.take_new(&alerts).is_empty());

        known.try_again(&["cedar".into()]);
        assert_eq!(known.take_new(&alerts), alerts);
    }

    #[test]
    fn an_alert_that_ends_while_the_prompt_waits_is_left_out() {
        let mut known = Known::default();
        let alerts = [alert("cedar"), alert("maple")];

        known.replace_active(&alerts);

        let waiting = known.take_new(&alerts);

        known.replace_active(&alerts[1..]);
        assert_eq!(known.still_active(&waiting), [&alerts[1]]);
    }
}
