use std::cell::RefCell;
use std::collections::BTreeSet;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, ProtocolObject};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSString, ns_string};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationRequest, UNNotificationSettings, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};

use super::application;
use super::messages::{Alert, Event, Snapshot};

pub const MOST_SHOWN_SEPARATELY: usize = 3;

static PROMPT_WAITS: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, PartialEq)]
struct Message {
    id: String,
    title: String,
    body: String,
    address: String,
    alerts: Vec<String>,
}

fn messages(alerts: &[&Alert], dashboard: &str) -> Vec<Message> {
    if alerts.len() > MOST_SHOWN_SEPARATELY {
        let titles: Vec<_> = alerts.iter().map(|alert| alert.title.as_str()).collect();

        return vec![Message {
            id: alerts[0].id.clone(),
            title: format!("{} new alerts", alerts.len()),
            body: titles.join("\n"),
            address: format!("{}/alerts", dashboard.trim_end_matches('/')),
            alerts: alerts.iter().map(|alert| alert.id.clone()).collect(),
        }];
    }

    alerts
        .iter()
        .filter_map(|alert| {
            Some(Message {
                id: alert.id.clone(),
                title: alert.title.clone(),
                body: alert.detail.clone(),
                address: alert.address.clone()?,
                alerts: vec![alert.id.clone()],
            })
        })
        .collect()
}

pub struct Opened {
    pub address: String,
    pub alerts: Vec<String>,
}

pub fn read(notification: &UNNotification) -> Option<Opened> {
    let info = notification.request().content().userInfo();
    let text = |value: Option<Retained<AnyObject>>| {
        value.and_then(|value| value.downcast::<NSString>().ok())
    };

    Some(Opened {
        address: text(info.objectForKey(ns_string!("address")))?.to_string(),
        alerts: text(info.objectForKey(ns_string!("alerts")))?
            .to_string()
            .split(' ')
            .map(String::from)
            .collect(),
    })
}

#[derive(Default)]
pub struct Notifications {
    on: std::cell::Cell<bool>,
    taken: RefCell<BTreeSet<String>>,
    active: RefCell<Option<BTreeSet<String>>>,
}

pub fn answer_clicks(delegate: &ProtocolObject<dyn UNUserNotificationCenterDelegate>) {
    UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(delegate));
}

impl Notifications {
    pub fn follow(&self, snapshot: &Snapshot, report: fn(Event)) {
        if !application::is_application() {
            return;
        }

        let turned_on = snapshot.notifications && !self.on.replace(snapshot.notifications);

        if turned_on {
            PROMPT_WAITS.store(true, Ordering::Relaxed);
            ask(|_| PROMPT_WAITS.store(false, Ordering::Relaxed));
        }

        let Some(alerts) = &snapshot.alerts else {
            return;
        };
        let active: BTreeSet<_> = alerts.iter().map(|alert| alert.id.clone()).collect();

        if self.active.borrow().as_ref() != Some(&active) {
            self.active.replace(Some(active.clone()));
            withdraw_ended(active);
        }

        let Some(dashboard) = &snapshot.dashboard else {
            return;
        };
        let mut taken = self.taken.borrow_mut();
        let new: Vec<_> = alerts
            .iter()
            .filter(|alert| alert.notify && taken.insert(alert.id.clone()))
            .collect();

        if !new.is_empty() {
            show(messages(&new, dashboard), report);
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

fn show(messages: Vec<Message>, report: fn(Event)) {
    ask(move |allowed| {
        if allowed {
            for message in &messages {
                let alerts = message.alerts.clone();

                add(message, move || report(Event::Notified(alerts.clone())));
            }
            return;
        }

        let alerts: Vec<_> = messages
            .iter()
            .flat_map(|message| message.alerts.clone())
            .collect();

        read_blocked(move |blocked| {
            if blocked {
                report(Event::Notified(alerts.clone()));
            }
        });
    });
}

fn add(message: &Message, shown: impl Fn() + 'static) {
    let content = UNMutableNotificationContent::new();
    let info = NSDictionary::from_retained_objects(
        &[ns_string!("address"), ns_string!("alerts")],
        &[
            NSString::from_str(&message.address),
            NSString::from_str(&message.alerts.join(" ")),
        ],
    );

    content.setTitle(&NSString::from_str(&message.title));
    content.setBody(&NSString::from_str(&message.body));
    content.setThreadIdentifier(ns_string!("alerts"));
    unsafe { content.setUserInfo(info.cast_unchecked()) };

    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&message.id),
        &content,
        None,
    );
    let added = RcBlock::new(move |error: *mut NSError| match unsafe { error.as_ref() } {
        None => shown(),
        Some(error) => crate::log::error("macOS refused a notification", error),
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

        assert_eq!(messages(&three, "https://frogs.example.test").len(), 3);

        let [message] = &messages(&four, "https://frogs.example.test/")[..] else {
            panic!("expected one notification");
        };

        assert_eq!(message.title, "4 new alerts");
        assert_eq!(message.address, "https://frogs.example.test/alerts");
        assert_eq!(message.alerts, ["cedar", "maple", "birch", "aspen"]);
    }
}
