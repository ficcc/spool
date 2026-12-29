//! Weekly bandwidth windows and effective caps.

use crate::settings::Settings;
use chrono::{Datelike, Local, Timelike};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SpeedWindow {
    pub id: String,
    /// 1 = Monday … 7 = Sunday.
    pub days: Vec<u8>,
    pub start_minute: u16,
    pub end_minute: u16,
    pub download_kbps: u32,
    pub upload_kbps: u32,
    pub pause: bool,
    pub enabled: bool,
}

impl Default for SpeedWindow {
    fn default() -> Self {
        SpeedWindow {
            id: String::new(),
            days: vec![],
            start_minute: 0,
            end_minute: 0,
            download_kbps: 0,
            upload_kbps: 0,
            pause: false,
            enabled: true,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ScheduleNow {
    pub pause: bool,
    pub download_kbps: u32,
    pub upload_kbps: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EffectiveNow {
    pub pause: bool,
    pub download_kbps: u32,
    pub upload_kbps: u32,
}

fn least_positive(current: u32, next: u32) -> u32 {
    if next == 0 {
        current
    } else if current == 0 {
        next
    } else {
        current.min(next)
    }
}

fn previous_day(day: u8) -> u8 {
    if day == 1 {
        7
    } else {
        day - 1
    }
}

/// Whether a rule covers a local day/minute. A crossing-midnight window belongs
/// to the day it started on.
pub fn window_active(window: &SpeedWindow, local_day: u8, minute: u16) -> bool {
    if !window.enabled || !(1..=7).contains(&local_day) || !window.days.contains(&local_day) && !window.days.contains(&previous_day(local_day)) {
        return false;
    }
    if window.start_minute == window.end_minute {
        return window.days.contains(&local_day);
    }
    if window.start_minute < window.end_minute {
        return window.days.contains(&local_day) && minute >= window.start_minute && minute < window.end_minute;
    }
    (window.days.contains(&local_day) && minute >= window.start_minute)
        || (window.days.contains(&previous_day(local_day)) && minute < window.end_minute)
}

/// The most restrictive active rule: pause wins; otherwise lowest positive caps.
pub fn schedule_now(windows: &[SpeedWindow], local_day: u8, minute: u16) -> ScheduleNow {
    let mut now = ScheduleNow::default();
    for window in windows {
        if !window_active(window, local_day, minute) {
            continue;
        }
        now.pause |= window.pause;
        now.download_kbps = least_positive(now.download_kbps, window.download_kbps);
        now.upload_kbps = least_positive(now.upload_kbps, window.upload_kbps);
    }
    now
}

/// The lowest non-zero cap among the inputs; zero means no cap.
pub fn effective_limit(per_job: u32, global: u32, schedule: u32, temporary: u32) -> u32 {
    [per_job, global, schedule, temporary].into_iter().fold(0, least_positive)
}

pub fn temporary_expired(settings: &Settings, now_ms: u64) -> bool {
    settings.temporary_limit_kbps > 0 && settings.temporary_limit_until.is_some_and(|until| until <= now_ms)
}

pub fn effective_now(settings: &Settings, now_ms: u64, day: u8, minute: u16) -> EffectiveNow {
    let scheduled = schedule_now(&settings.speed_windows, day, minute);
    let temporary = if settings.temporary_limit_kbps > 0
        && settings.temporary_limit_until.map_or(true, |until| until > now_ms)
    {
        settings.temporary_limit_kbps
    } else {
        0
    };
    EffectiveNow {
        pause: scheduled.pause,
        download_kbps: least_positive(scheduled.download_kbps, temporary),
        upload_kbps: scheduled.upload_kbps,
    }
}

pub fn local_day_minute() -> (u8, u16) {
    let now = Local::now();
    (now.weekday().number_from_monday() as u8, (now.hour() * 60 + now.minute()) as u16)
}

pub fn current_effective(settings: &Settings, now_ms: u64) -> EffectiveNow {
    let (day, minute) = local_day_minute();
    effective_now(settings, now_ms, day, minute)
}

pub fn torrent_caps(settings: &Settings, now_ms: u64) -> (u32, u32) {
    let effective = current_effective(settings, now_ms);
    (
        effective_limit(0, settings.torrent_download_limit_kbps, effective.download_kbps, 0),
        effective_limit(0, settings.torrent_upload_limit_kbps, effective.upload_kbps, 0),
    )
}

pub fn validate_windows(windows: &[SpeedWindow]) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    for window in windows {
        if window.id.trim().is_empty() {
            return Err("A schedule rule needs an id.".into());
        }
        if !ids.insert(window.id.clone()) {
            return Err("Two schedule rules cannot share the same id.".into());
        }
        if window.days.is_empty() || window.days.iter().any(|d| !(1..=7).contains(d)) {
            return Err("Choose at least one valid weekday for each schedule rule.".into());
        }
        if window.start_minute > 1439 || window.end_minute > 1439 {
            return Err("Schedule times must be valid times of day.".into());
        }
        if window.download_kbps > 1_000_000 || window.upload_kbps > 1_000_000 {
            return Err("Schedule speed limits are too large.".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(days: &[u8], start: u16, end: u16) -> SpeedWindow {
        SpeedWindow {
            id: "w".into(),
            days: days.to_vec(),
            start_minute: start,
            end_minute: end,
            download_kbps: 100,
            upload_kbps: 20,
            pause: false,
            enabled: true,
        }
    }

    #[test]
    fn weekday_boundaries_are_start_inclusive_and_end_exclusive() {
        let w = window(&[1], 60, 120);
        assert!(window_active(&w, 1, 60));
        assert!(window_active(&w, 1, 119));
        assert!(!window_active(&w, 1, 120));
        assert!(!window_active(&w, 1, 59));
        assert!(!window_active(&w, 2, 70));
        assert!(!window_active(&SpeedWindow { enabled: false, ..w.clone() }, 1, 70));
    }

    #[test]
    fn overnight_windows_use_their_start_day_and_continue_next_morning() {
        let w = window(&[1], 1320, 420);
        assert!(window_active(&w, 1, 1320));
        assert!(window_active(&w, 1, 1439));
        assert!(window_active(&w, 2, 0));
        assert!(window_active(&w, 2, 419));
        assert!(!window_active(&w, 2, 420));
        assert!(!window_active(&w, 2, 1319));
        assert!(!window_active(&w, 2, 1320)); // a new Tuesday window did not start
        assert!(!window_active(&w, 7, 0));
    }

    #[test]
    fn equal_times_mean_the_whole_selected_day() {
        let w = window(&[3], 0, 0);
        assert!(window_active(&w, 3, 0));
        assert!(window_active(&w, 3, 1439));
        assert!(!window_active(&w, 4, 0));
    }

    #[test]
    fn overlapping_windows_pause_wins_and_lowest_positive_cap_wins() {
        let a = SpeedWindow { id: "a".into(), download_kbps: 500, upload_kbps: 100, ..window(&[1], 0, 1439) };
        let b = SpeedWindow { id: "b".into(), download_kbps: 100, upload_kbps: 50, pause: true, ..window(&[1], 0, 1439) };
        let c = SpeedWindow { id: "c".into(), download_kbps: 0, upload_kbps: 0, ..window(&[1], 0, 1439) };
        assert_eq!(schedule_now(&[a, b, c], 1, 0), ScheduleNow { pause: true, download_kbps: 100, upload_kbps: 50 });
        let a = SpeedWindow { id: "a".into(), download_kbps: 500, upload_kbps: 100, ..window(&[1], 0, 1439) };
        let c = SpeedWindow { id: "c".into(), download_kbps: 0, upload_kbps: 20, ..window(&[1], 0, 1439) };
        assert_eq!(schedule_now(&[a, c], 1, 0), ScheduleNow { pause: false, download_kbps: 500, upload_kbps: 20 });
    }

    #[test]
    fn effective_limit_ignores_zero_and_picks_the_smallest_positive() {
        assert_eq!(effective_limit(0, 0, 0, 0), 0);
        assert_eq!(effective_limit(0, 400, 100, 0), 100);
        assert_eq!(effective_limit(50, 400, 100, 75), 50);
        assert_eq!(effective_limit(0, 0, 0, 75), 75);
    }

    #[test]
    fn effective_now_combines_schedule_and_temporary_limit() {
        let mut s = Settings::default();
        s.speed_windows = vec![window(&[1], 0, 1439)];
        s.temporary_limit_kbps = 30;
        s.temporary_limit_until = Some(2_000);
        assert_eq!(effective_now(&s, 1_000, 1, 0), EffectiveNow { pause: false, download_kbps: 30, upload_kbps: 20 });
        assert_eq!(effective_now(&s, 2_000, 1, 0), EffectiveNow { pause: false, download_kbps: 100, upload_kbps: 20 });
        assert!(temporary_expired(&s, 2_000));
        assert!(!temporary_expired(&s, 1_999));
    }

    #[test]
    fn windows_validation_catches_bad_rows() {
        assert!(validate_windows(&[window(&[1], 0, 1439)]).is_ok());
        assert!(validate_windows(&[window(&[], 0, 1439)]).is_err());
        assert!(validate_windows(&[window(&[8], 0, 1439)]).is_err());
        assert!(validate_windows(&[window(&[1], 1440, 0)]).is_err());
        assert!(validate_windows(&[SpeedWindow { download_kbps: 1_000_001, ..window(&[1], 0, 10) }]).is_err());
        let dup = [window(&[1], 0, 10), window(&[2], 0, 10)];
        assert!(validate_windows(&dup).is_err());
    }
}
