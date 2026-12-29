use std::cell::RefCell;
use std::collections::BTreeSet;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use block2::RcBlock;
use objc2::runtime::{Bool, ProtocolObject};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSString, ns_string};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationRequest, UNNotificationSettings, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};

use super::local_time::MacClock;
use super::messages::{Alert, Event, Reset, Snapshot};
use super::settings::Topic;
use super::wording;

pub const MOST_SHOWN_SEPARATELY: usize = 3;

static PROMPT_WAITS: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, PartialEq)]
struct Message {
    id: String,
    title: String,
    body: String,
    address: Option<String>,
    covers: Vec<String>,
}

fn page(dashboard: Option<&str>, path: &str) -> Option<String> {
    dashboard.map(|dashboard| format!("{}{path}", dashboard.trim_end_matches('/')))
}

pub struct Opened {
    pub address: Option<String>,
    pub alerts: Vec<String>,
}

pub fn read(notification: &UNNotification) -> Opened {
    let info = notification.request().content().userInfo();
    let text = |key: &NSString| {
        let value = info.objectForKey(key)?.downcast::<NSString>().ok()?;

        Some(value.to_string())
    };

    Opened {
        address: text(ns_string!("address")),
        alerts: text(ns_string!("alerts"))
            .map(|alerts| alerts.split(' ').map(String::from).collect())
            .unwrap_or_default(),
    }
}

trait Listed: Clone + 'static {
    const TOPIC: Topic;

    fn id(&self) -> &String;
    fn notify(&self) -> bool;
    fn messages(listed: &[&Self], dashboard: Option<&str>) -> Vec<Message>;
}

impl Listed for Alert {
    const TOPIC: Topic = Topic::Alerts;

    fn id(&self) -> &String {
        &self.id
    }

    fn notify(&self) -> bool {
        self.notify
    }

    fn messages(alerts: &[&Self], dashboard: Option<&str>) -> Vec<Message> {
        if alerts.len() > MOST_SHOWN_SEPARATELY {
            let titles: Vec<_> = alerts.iter().map(|alert| alert.title.as_str()).collect();

            return vec![Message {
                id: alerts[0].id.clone(),
                title: format!("{} new alerts", alerts.len()),
                body: titles.join("\n"),
                address: page(dashboard, "/alerts"),
                covers: alerts.iter().map(|alert| alert.id.clone()).collect(),
            }];
        }

        alerts
            .iter()
            .map(|alert| Message {
                id: alert.id.clone(),
                title: alert.title.clone(),
                body: alert.detail.clone(),
                address: alert.address.clone(),
                covers: vec![alert.id.clone()],
            })
            .collect()
    }
}

impl Listed for Reset {
    const TOPIC: Topic = Topic::Resets;

    fn id(&self) -> &String {
        &self.reset.id
    }

    fn notify(&self) -> bool {
        self.notify
    }

    fn messages(resets: &[&Self], dashboard: Option<&str>) -> Vec<Message> {
        let clock = MacClock::new();

        resets
            .iter()
            .map(|Reset { reset, .. }| Message {
                id: reset.id.clone(),
                title: wording::reset_title(reset),
                body: wording::reset_body(reset, &clock),
                address: page(dashboard, "/limits"),
                covers: vec![reset.id.clone()],
            })
            .collect()
    }
}

#[derive(Default)]
struct Taken(BTreeSet<String>);

impl Taken {
    fn take_new<T: Listed>(&mut self, listed: &[T]) -> Vec<T> {
        self.0
            .retain(|id| listed.iter().any(|item| item.notify() && item.id() == id));

        listed
            .iter()
            .filter(|item| item.notify() && self.0.insert(item.id().clone()))
            .cloned()
            .collect()
    }

    fn still_wanted<'a, T: Listed>(&self, waiting: &'a [T]) -> Vec<&'a T> {
        waiting
            .iter()
            .filter(|item| self.0.contains(item.id()))
            .collect()
    }

    fn try_again(&mut self, ids: &[String]) {
        self.0.retain(|id| !ids.contains(id));
    }
}

#[derive(Default)]
pub struct Notifications {
    topics: RefCell<BTreeSet<Topic>>,
    active_alerts: RefCell<Option<BTreeSet<String>>>,
    alerts: Arc<Mutex<Taken>>,
    resets: Arc<Mutex<Taken>>,
}

pub fn answer_clicks(delegate: &ProtocolObject<dyn UNUserNotificationCenterDelegate>) {
    UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(delegate));
}

impl Notifications {
    pub fn follow(&self, snapshot: &Snapshot, report: fn(Event)) {
        let before = self.topics.replace(snapshot.notifies_about.clone());

        if !snapshot.notifies_about.is_subset(&before) {
            PROMPT_WAITS.store(true, Ordering::Relaxed);
            ask(|_| PROMPT_WAITS.store(false, Ordering::Relaxed));
        }

        if let Some(alerts) = &snapshot.alerts {
            let active: BTreeSet<_> = alerts.iter().map(|alert| alert.id.clone()).collect();

            if self.active_alerts.replace(Some(active.clone())).as_ref() != Some(&active) {
                withdraw_ended(active);
            }

            show_new(&self.alerts, alerts, snapshot, report);
        }

        show_new(&self.resets, &snapshot.resets, snapshot, report);
    }
}

fn show_new<T: Listed + Send>(
    taken: &Arc<Mutex<Taken>>,
    listed: &[T],
    snapshot: &Snapshot,
    report: fn(Event),
) {
    let new = taken.lock().unwrap().take_new(listed);

    if !new.is_empty() {
        show(new, snapshot.dashboard.clone(), taken.clone(), report);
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

fn show<T: Listed>(
    waiting: Vec<T>,
    dashboard: Option<String>,
    taken: Arc<Mutex<Taken>>,
    report: fn(Event),
) {
    ask(move |allowed| {
        if allowed {
            let wanted = taken.lock().unwrap().still_wanted(&waiting);

            for message in T::messages(&wanted, dashboard.as_deref()) {
                let taken = taken.clone();
                let covers = message.covers.clone();

                add(&message, T::TOPIC, move |shown| {
                    if shown {
                        report(Event::Notified(T::TOPIC, covers.clone()));
                    } else {
                        taken.lock().unwrap().try_again(&covers);
                    }
                });
            }
            return;
        }

        let taken = taken.clone();
        let ids: Vec<_> = waiting.iter().map(|item| item.id().clone()).collect();

        read_blocked(move |blocked| {
            if blocked {
                report(Event::Notified(T::TOPIC, ids.clone()));
            } else {
                taken.lock().unwrap().try_again(&ids);
            }
        });
    });
}

fn add(message: &Message, topic: Topic, then: impl Fn(bool) + 'static) {
    let content = UNMutableNotificationContent::new();
    let thread = match topic {
        Topic::Alerts => ns_string!("alerts"),
        Topic::Resets => ns_string!("limits"),
    };
    let mut keys = vec![thread];
    let mut values = vec![NSString::from_str(&message.covers.join(" "))];

    if let Some(address) = &message.address {
        keys.push(ns_string!("address"));
        values.push(NSString::from_str(address));
    }

    let info = NSDictionary::from_retained_objects(&keys, &values);

    content.setTitle(&NSString::from_str(&message.title));
    content.setBody(&NSString::from_str(&message.body));
    content.setThreadIdentifier(thread);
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
                let alerts = read(notification).alerts;

                !alerts.is_empty() && alerts.iter().all(|alert| !active.contains(alert))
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

        assert_eq!(Alert::messages(&three, None).len(), 3);

        let [message] = &Alert::messages(&four, Some("https://frogs.example.test/"))[..] else {
            panic!("expected one notification");
        };

        assert_eq!(message.title, "4 new alerts");
        assert_eq!(
            message.address.as_deref(),
            Some("https://frogs.example.test/alerts")
        );
        assert_eq!(message.covers, ["cedar", "maple", "birch", "aspen"]);
    }

    #[test]
    fn a_refused_notification_is_tried_again() {
        let mut taken = Taken::default();
        let alerts = [alert("cedar")];

        assert_eq!(taken.take_new(&alerts), alerts);
        assert!(taken.take_new(&alerts).is_empty());

        taken.try_again(&["cedar".into()]);
        assert_eq!(taken.take_new(&alerts), alerts);
    }

    #[test]
    fn an_alert_that_ends_or_is_turned_off_while_the_prompt_waits_is_left_out() {
        let mut taken = Taken::default();
        let alerts = ["cedar", "maple", "birch"].map(alert);
        let waiting = taken.take_new(&alerts);
        let turned_off = Alert {
            notify: false,
            ..alert("birch")
        };

        taken.take_new(&[alert("maple"), turned_off]);
        assert_eq!(taken.still_wanted(&waiting), [&alerts[1]]);
    }
}
