//! Bytes per second one direction of a tunnel carries (`TELO_CONTROL_PLANE_MAX_SHARE_BYTES_PER_SECOND`): each
//! piece waits until the bytes before it are paid for. No Node twin.

use std::time::Duration;

use tokio::time::Instant;

pub struct ByteRate {
    per_second: u64,
    /// When the bytes taken so far are paid for.
    paid_at: Instant,
}

impl ByteRate {
    /// `None` for no shaping.
    pub fn of(per_second: Option<u64>) -> Option<Self> {
        per_second.filter(|rate| *rate > 0).map(|per_second| Self { per_second, paid_at: Instant::now() })
    }

    /// Waits until `bytes` may pass.
    pub async fn take(&mut self, bytes: usize) {
        let now = Instant::now();
        let start = self.paid_at.max(now);
        let cost = Duration::from_secs_f64(bytes as f64 / self.per_second as f64);
        self.paid_at = start + cost;
        tokio::time::sleep_until(start).await;
    }
}
