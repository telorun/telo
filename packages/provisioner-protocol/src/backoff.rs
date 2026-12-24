use std::time::Duration;

/// The shortest wait before a call is tried again.
pub const MIN_DELAY: Duration = Duration::from_secs(5);
/// The longest wait of a retried call.
pub const MAX_DELAY: Duration = Duration::from_secs(60);
/// How often a refused call is tried again when nothing else changes.
pub const REFUSAL_RETRY_INTERVAL: Duration = Duration::from_secs(10 * 60);

/// The wait after `attempt` earlier failures in a row (0 for the first): 5 seconds, doubling to 60.
pub fn backoff(attempt: u32) -> Duration {
    let doubled = MIN_DELAY.saturating_mul(2u32.saturating_pow(attempt.min(8)));
    doubled.min(MAX_DELAY)
}

/// A `Retry-After` header as a wait clamped to 5..=60 seconds. Only delta-seconds count: an
/// HTTP-date needs a clock, which this crate has none of, so it reads as absent.
pub fn retry_after(header: &str) -> Option<Duration> {
    let text = header.trim();
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let seconds = text.parse::<u64>().unwrap_or(u64::MAX);
    Some(Duration::from_secs(seconds).clamp(MIN_DELAY, MAX_DELAY))
}

/// The wait before the next try: the clamped `Retry-After` when there is one, else the backoff.
pub fn delay_after(retry_after_header: Option<&str>, attempt: u32) -> Duration {
    retry_after_header.and_then(retry_after).unwrap_or_else(|| backoff(attempt))
}
