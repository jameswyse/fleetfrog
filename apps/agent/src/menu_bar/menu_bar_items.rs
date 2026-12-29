use objc2::rc::Retained;
use objc2::runtime::{NSObject, ProtocolObject, Sel};
use objc2::{MainThreadMarker, Message};
use objc2_app_kit::{NSMenu, NSMenuDelegate};

use super::frog_item::{self, FrogItem, keep_position_from_before_the_app};
use super::limits_item::{self, LimitsItem};
use super::messages::LIMIT_TOOLS;
use super::status_item::{save_position, saved_position};

const NEXT_TO_EACH_OTHER: f64 = 0.01;

pub struct MenuBarItems {
    pub limits: Vec<LimitsItem>,
    pub frog: FrogItem,
}

pub struct MenuBarMenus<'a> {
    pub frog: &'a NSMenu,
    pub delegate: &'a ProtocolObject<dyn NSMenuDelegate>,
    pub target: Retained<NSObject>,
    pub refresh: Sel,
}

impl MenuBarItems {
    pub fn new(mtm: MainThreadMarker, shown_limits: &[String], menus: MenuBarMenus) -> Self {
        keep_position_from_before_the_app();
        place_after_a_frog_that_was_moved(shown_limits);

        let limits = shown_limits
            .iter()
            .rev()
            .map(|tool| LimitsItem::new(mtm, tool, menus.delegate, &menus.target, menus.refresh))
            .collect();

        Self {
            limits,
            frog: FrogItem::new(menus.frog, menus.target.retain()),
        }
    }

    pub fn remove_all_except(&mut self, shown_limits: &[String]) {
        self.limits.retain(|item| shown_limits.contains(&item.tool));
    }

    pub fn has_all(&self, shown_limits: &[String]) -> bool {
        self.limits.len() == shown_limits.len()
    }
}

fn place_after_a_frog_that_was_moved(shown_limits: &[String]) {
    let Some(frog) = saved_position(&frog_item::autosave_name()) else {
        return;
    };

    for (tool, distance) in LIMIT_TOOLS.iter().zip(1_u32..) {
        let name = limits_item::autosave_name(tool);

        if shown_limits.iter().any(|shown| shown == tool) && saved_position(&name).is_none() {
            save_position(&name, frog - f64::from(distance) * NEXT_TO_EACH_OTHER);
        }
    }
}
