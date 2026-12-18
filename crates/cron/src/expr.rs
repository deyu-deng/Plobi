use crate::{CronError, CronResult};
use std::collections::BTreeSet;

/// Parsed single field of a 5-field cron expression (`min hour dom month dow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronField {
    allowed: BTreeSet<u32>,
}

impl CronField {
    pub fn matches(&self, value: u32) -> bool {
        self.allowed.contains(&value)
    }

    pub fn parse(raw: &str, min: u32, max: u32, normalize_seven_to_zero: bool) -> CronResult<Self> {
        let mut allowed = BTreeSet::new();
        for part in raw.split(',') {
            let token = part.trim();
            if token.is_empty() {
                return Err(CronError::InvalidSchedule(format!("empty cron field part in '{raw}'")));
            }
            let (range_part, step) = match token.split_once('/') {
                Some((lhs, rhs)) => {
                    let s: u32 = rhs.trim().parse().map_err(|_| {
                        CronError::InvalidSchedule(format!("invalid cron step '{rhs}' in '{raw}'"))
                    })?;
                    if s == 0 {
                        return Err(CronError::InvalidSchedule(format!("cron step must be > 0 in '{raw}'")));
                    }
                    (lhs.trim(), s)
                }
                None => (token, 1),
            };

            let (start, end) = if range_part == "*" {
                (min, max)
            } else if let Some((a, b)) = range_part.split_once('-') {
                let start_v = parse_num(a, min, max, normalize_seven_to_zero, raw)?;
                let end_v = parse_num(b, min, max, normalize_seven_to_zero, raw)?;
                if start_v > end_v {
                    return Err(CronError::InvalidSchedule(format!(
                        "descending cron range '{range_part}' in '{raw}'"
                    )));
                }
                (start_v, end_v)
            } else {
                let v = parse_num(range_part, min, max, normalize_seven_to_zero, raw)?;
                // `5/15` in cron means starting at 5 through max every 15 units.
                if token.contains('/') {
                    (v, max)
                } else {
                    (v, v)
                }
            };

            let mut cur = start;
            while cur <= end {
                let normalized = if normalize_seven_to_zero && cur == 7 { 0 } else { cur };
                allowed.insert(normalized);
                match cur.checked_add(step) {
                    Some(next) => cur = next,
                    None => break,
                }
            }
        }

        if allowed.is_empty() {
            return Err(CronError::InvalidSchedule(format!("empty cron field '{raw}'")));
        }
        Ok(Self { allowed })
    }
}

fn parse_num(
    raw: &str,
    min: u32,
    max: u32,
    normalize_seven_to_zero: bool,
    full_expr: &str,
) -> CronResult<u32> {
    let trimmed = raw.trim();
    let v: u32 = trimmed.parse().map_err(|_| {
        CronError::InvalidSchedule(format!("invalid cron number '{trimmed}' in '{full_expr}'"))
    })?;
    let effective_max = if normalize_seven_to_zero { max.max(7) } else { max };
    if v < min || v > effective_max {
        return Err(CronError::InvalidSchedule(format!(
            "cron value {v} out of range [{min}, {effective_max}] in '{full_expr}'"
        )));
    }
    Ok(if normalize_seven_to_zero && v == 7 { 0 } else { v })
}

/// Standard 5-field cron expression evaluated in UTC (`minute hour dom month dow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronExpr {
    pub raw: String,
    pub minute: CronField,
    pub hour: CronField,
    pub dom: CronField,
    pub month: CronField,
    pub dow: CronField,
    dom_wildcard: bool,
    dow_wildcard: bool,
}

#[derive(Debug, Clone, Copy)]
struct UtcDateTime {
    year: i64,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    dow: u32, // 0 = Sunday .. 6 = Saturday
}

/// Converts Unix timestamp (seconds) to UTC calendar fields using Howard Hinnant's algorithm.
fn unix_to_utc(secs: i64) -> UtcDateTime {
    let days = secs.div_euclid(86_400);
    let secs_of_day = secs.rem_euclid(86_400) as u32;
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;

    // 1970-01-01 was Thursday (4).
    let dow = (days + 4).rem_euclid(7) as u32;

    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = y + if m <= 2 { 1 } else { 0 };

    UtcDateTime {
        year,
        month: m as u32,
        day: d as u32,
        hour,
        minute,
        dow,
    }
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

impl CronExpr {
    pub fn parse(raw: &str) -> CronResult<Self> {
        let trimmed = raw.trim();
        let fields: Vec<&str> = trimmed.split_whitespace().collect();
        if fields.len() != 5 {
            return Err(CronError::InvalidSchedule(format!(
                "expected 5 cron fields, got {}: '{trimmed}'",
                fields.len()
            )));
        }
        Ok(Self {
            raw: trimmed.to_string(),
            minute: CronField::parse(fields[0], 0, 59, false)?,
            hour: CronField::parse(fields[1], 0, 23, false)?,
            dom: CronField::parse(fields[2], 1, 31, false)?,
            month: CronField::parse(fields[3], 1, 12, false)?,
            dow: CronField::parse(fields[4], 0, 6, true)?,
            dom_wildcard: fields[2] == "*",
            dow_wildcard: fields[4] == "*",
        })
    }

    pub fn matches_unix(&self, unix_secs: i64) -> bool {
        let dt = unix_to_utc(unix_secs);
        if !self.month.matches(dt.month) || !self.hour.matches(dt.hour) || !self.minute.matches(dt.minute) {
            return false;
        }
        // Standard Vixie cron semantics: if both DOM and DOW are restricted, match either (OR).
        if !self.dom_wildcard && !self.dow_wildcard {
            self.dom.matches(dt.day) || self.dow.matches(dt.dow)
        } else {
            self.dom.matches(dt.day) && self.dow.matches(dt.dow)
        }
    }

    /// Computes the next strictly-future matching minute boundary after `now_unix_secs`.
    /// Searches up to 4 years ahead (covers leap years like Feb 29).
    pub fn next_after(&self, now_unix_secs: f64) -> Option<f64> {
        let start_min = (now_unix_secs.floor() as i64).div_euclid(60) * 60 + 60;
        let max_secs = start_min + 4 * 366 * 86_400;
        let mut t = start_min;

        while t <= max_secs {
            let dt = unix_to_utc(t);
            if !self.month.matches(dt.month) {
                let remaining_days = (days_in_month(dt.year, dt.month) - dt.day) as i64;
                t += (remaining_days + 1) * 86_400 - (dt.hour as i64) * 3600 - (dt.minute as i64) * 60;
                continue;
            }
            let day_ok = if !self.dom_wildcard && !self.dow_wildcard {
                self.dom.matches(dt.day) || self.dow.matches(dt.dow)
            } else {
                self.dom.matches(dt.day) && self.dow.matches(dt.dow)
            };
            if !day_ok {
                t += 86_400 - (dt.hour as i64) * 3600 - (dt.minute as i64) * 60;
                continue;
            }
            if !self.hour.matches(dt.hour) {
                t += 3600 - (dt.minute as i64) * 60;
                continue;
            }
            if !self.minute.matches(dt.minute) {
                t += 60;
                continue;
            }
            return Some(t as f64);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_and_rejects_invalid_cron_exprs() {
        assert!(CronExpr::parse("*/15 9-17 * * 1-5").is_ok());
        assert!(CronExpr::parse("0 0 1,15 * 7").is_ok());
        assert!(CronExpr::parse("60 * * * *").is_err());
        assert!(CronExpr::parse("*/0 * * * *").is_err());
        assert!(CronExpr::parse("5-2 * * * *").is_err());
        assert!(CronExpr::parse("* * * *").is_err());
    }

    #[test]
    fn computes_exact_next_minute_hour_and_weekday() {
        // 1970-01-01 00:00:00 UTC was Thursday (dow=4)
        let every_15 = CronExpr::parse("*/15 * * * *").unwrap();
        assert_eq!(every_15.next_after(0.0), Some(900.0));
        assert_eq!(every_15.next_after(900.0), Some(1800.0));

        // Next Friday (dow=5) at 09:30 UTC -> 1970-01-02 09:30:00 = 86400 + 9*3600 + 30*60
        let fri_930 = CronExpr::parse("30 9 * * 5").unwrap();
        assert_eq!(fri_930.next_after(0.0), Some(86_400.0 + 9.0 * 3600.0 + 30.0 * 60.0));

        // Sunday represented as 7 matches 1970-01-04 00:00:00 UTC
        let sun = CronExpr::parse("0 0 * * 7").unwrap();
        assert_eq!(sun.next_after(0.0), Some(3.0 * 86_400.0));
    }
}
