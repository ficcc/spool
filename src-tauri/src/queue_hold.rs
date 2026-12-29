//! Session-only queue holds: automatic starts wait, but explicit user actions work.

use serde::Serialize;
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueState {
    pub manual_held: bool,
    pub schedule_held: bool,
}

#[derive(Default)]
pub struct QueueHolds {
    manual: bool,
    schedule: bool,
    manual_ids: HashSet<String>,
    schedule_ids: HashSet<String>,
}

impl QueueHolds {
    pub fn enter_manual(&mut self, running: &[String]) {
        self.manual = true;
        self.manual_ids.extend(running.iter().cloned());
    }

    pub fn enter_schedule(&mut self, running: &[String]) {
        self.schedule = true;
        self.schedule_ids.extend(running.iter().cloned());
    }

    pub fn leave_manual(&mut self) -> Vec<String> {
        self.manual = false;
        self.take_ready()
    }

    pub fn leave_schedule(&mut self) -> Vec<String> {
        self.schedule = false;
        self.take_ready()
    }

    fn take_ready(&mut self) -> Vec<String> {
        if self.manual || self.schedule {
            return vec![];
        }
        let mut ids = HashSet::new();
        ids.extend(self.manual_ids.drain());
        ids.extend(self.schedule_ids.drain());
        let mut ready: Vec<String> = ids.into_iter().collect();
        ready.sort();
        ready
    }

    /// A user Pause/Resume/Cancel/Remove overrides any automatic resume for this job.
    pub fn user_changed(&mut self, id: &str) {
        self.manual_ids.remove(id);
        self.schedule_ids.remove(id);
    }

    pub fn auto_start_allowed(&self) -> bool {
        !self.manual && !self.schedule
    }

    pub fn state(&self) -> QueueState {
        QueueState { manual_held: self.manual, schedule_held: self.schedule }
    }
}

#[cfg(test)]
mod tests {
    use super::QueueHolds;
    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn manual_hold_blocks_auto_start_and_resumes_only_its_paused_records() {
        let mut hold = QueueHolds::default();
        hold.enter_manual(&ids(&["a", "b"]));
        assert!(!hold.auto_start_allowed());
        assert_eq!(hold.leave_manual(), ids(&["a", "b"]));
        assert!(hold.auto_start_allowed());
    }

    #[test]
    fn a_user_change_removes_the_job_from_automatic_resume() {
        let mut hold = QueueHolds::default();
        hold.enter_manual(&ids(&["a", "b"]));
        hold.user_changed("a");
        assert_eq!(hold.leave_manual(), ids(&["b"]));
    }

    #[test]
    fn two_holds_only_release_when_both_clear_and_remember_manual_records() {
        let mut hold = QueueHolds::default();
        hold.enter_manual(&ids(&["a"]));
        hold.enter_schedule(&ids(&["b"]));
        assert_eq!(hold.leave_manual(), Vec::<String>::new());
        assert!(!hold.auto_start_allowed());
        assert_eq!(hold.leave_schedule(), ids(&["a", "b"]));
        assert!(hold.auto_start_allowed());
    }

    #[test]
    fn leaving_a_hold_while_another_remains_does_not_resume_anything() {
        let mut hold = QueueHolds::default();
        hold.enter_schedule(&ids(&["s"]));
        hold.enter_manual(&ids(&["m"]));
        assert_eq!(hold.leave_schedule(), Vec::<String>::new());
        assert_eq!(hold.leave_manual(), ids(&["m", "s"]));
    }

    #[test]
    fn state_reports_both_reasons() {
        let mut hold = QueueHolds::default();
        hold.enter_manual(&ids(&["a"]));
        assert!(hold.state().manual_held);
        assert!(!hold.state().schedule_held);
        hold.enter_schedule(&ids(&["b"]));
        assert!(hold.state().schedule_held);
    }
}
