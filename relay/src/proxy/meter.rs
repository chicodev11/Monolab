use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::accounts::store::Store;
use crate::accounts::util::DAY;

#[derive(Clone, Debug)]
pub struct Limits {
    pub per_name: usize,
    pub rate: u64,
    pub daily: u64,
    pub total: usize,
    pub per_ip_minute: u32,
    pub handshake: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            per_name: 10,
            rate: 2 * 1024 * 1024,
            daily: 10 * 1024 * 1024 * 1024,
            total: 300,
            per_ip_minute: 20,
            handshake: Duration::from_secs(5),
        }
    }
}

impl Limits {
    pub fn from_env() -> Self {
        let mut limits = Self::default();
        let get = |key: &str| std::env::var(key).ok().and_then(|one| one.trim().parse::<u64>().ok());
        if let Some(one) = get("MONOLAB_PROXY_PER_NAME") {
            limits.per_name = one as usize;
        }
        if let Some(one) = get("MONOLAB_PROXY_RATE") {
            limits.rate = one;
        }
        if let Some(one) = get("MONOLAB_PROXY_DAILY") {
            limits.daily = one;
        }
        if let Some(one) = get("MONOLAB_PROXY_TOTAL") {
            limits.total = one as usize;
        }
        if let Some(one) = get("MONOLAB_PROXY_PER_IP") {
            limits.per_ip_minute = one as u32;
        }
        limits
    }
}

struct Bucket {
    tokens: f64,
    at: Instant,
}

#[derive(Default)]
struct Day {
    day: u64,
    stored: u64,
    fresh: u64,
}

#[derive(Default)]
pub struct Meter {
    buckets: Mutex<HashMap<String, Bucket>>,
    days: Mutex<HashMap<String, Day>>,
}

pub fn today(now: u64) -> u64 {
    now / DAY
}

impl Meter {
    pub fn charge(&self, user: &str, bytes: u64, rate: u64, now: u64, store: &Store) -> Duration {
        {
            let mut days = self.days.lock().expect("meter poisoned");
            let day = today(now);
            let entry = days.entry(user.to_string()).or_default();
            if entry.day != day {
                if entry.fresh > 0 {
                    let _ = store.add_proxy_bytes(user, entry.day, entry.fresh);
                }
                *entry = Day { day, stored: store.proxy_bytes(user, day).unwrap_or(0), fresh: 0 };
            }
            entry.fresh += bytes;
        }
        let mut buckets = self.buckets.lock().expect("meter poisoned");
        let rate = rate.max(1) as f64;
        let bucket = buckets.entry(user.to_string()).or_insert(Bucket { tokens: rate, at: Instant::now() });
        let since = bucket.at.elapsed().as_secs_f64();
        bucket.at = Instant::now();
        bucket.tokens = (bucket.tokens + since * rate).min(rate) - bytes as f64;
        if bucket.tokens >= 0.0 { Duration::ZERO } else { Duration::from_secs_f64(-bucket.tokens / rate) }
    }

    pub fn used_today(&self, user: &str, now: u64, store: &Store) -> u64 {
        let mut days = self.days.lock().expect("meter poisoned");
        let day = today(now);
        let entry = days.entry(user.to_string()).or_default();
        if entry.day != day {
            if entry.fresh > 0 {
                let _ = store.add_proxy_bytes(user, entry.day, entry.fresh);
            }
            *entry = Day { day, stored: store.proxy_bytes(user, day).unwrap_or(0), fresh: 0 };
        }
        entry.stored + entry.fresh
    }

    pub fn flush(&self, store: &Store) {
        let mut days = self.days.lock().expect("meter poisoned");
        for (user, entry) in days.iter_mut() {
            if entry.fresh > 0 && store.add_proxy_bytes(user, entry.day, entry.fresh).is_ok() {
                entry.stored += entry.fresh;
                entry.fresh = 0;
            }
        }
        self.buckets.lock().expect("meter poisoned").retain(|_, bucket| bucket.at.elapsed() < Duration::from_secs(600));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_and_days() {
        let dir = std::env::temp_dir().join(format!("monolab-meter-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::open(&dir.join("a.db")).unwrap();
        let meter = Meter::default();
        let now = 10 * DAY + 5;
        assert_eq!(meter.charge("u", 1000, 1000, now, &store), Duration::ZERO);
        let wait = meter.charge("u", 1000, 1000, now, &store);
        assert!(wait > Duration::from_millis(900) && wait <= Duration::from_secs(1), "{wait:?}");
        assert_eq!(meter.used_today("u", now, &store), 2000);
        meter.flush(&store);
        assert_eq!(store.proxy_bytes("u", 10).unwrap(), 2000);
        assert_eq!(meter.used_today("u", now + DAY, &store), 0);
        let _ = std::fs::remove_dir_all(dir);
    }
}
