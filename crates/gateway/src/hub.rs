use plobi_runtime::RuntimeEvent;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

const DEFAULT_HUB_CAPACITY: usize = 256;

/// Envelope broadcast to multi-session event subscribers (`GET /api/events`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BroadcastEnvelope {
    pub session_id: String,
    pub event: RuntimeEvent,
}

/// Lightweight fan-out event hub for SSE/WebSocket subscribers.
#[derive(Clone)]
pub struct EventHub {
    tx: broadcast::Sender<BroadcastEnvelope>,
}

impl Default for EventHub {
    fn default() -> Self {
        Self::new(DEFAULT_HUB_CAPACITY)
    }
}

impl EventHub {
    pub fn new(capacity: usize) -> Self {
        let (tx, _) = broadcast::channel(capacity.max(16));
        Self { tx }
    }

    pub fn publish(&self, session_id: impl Into<String>, event: RuntimeEvent) {
        // Ignore SendError when there are zero active subscribers.
        let _ = self.tx.send(BroadcastEnvelope {
            session_id: session_id.into(),
            event,
        });
    }

    pub fn subscribe(&self) -> broadcast::Receiver<BroadcastEnvelope> {
        self.tx.subscribe()
    }

    pub fn subscriber_count(&self) -> usize {
        self.tx.receiver_count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn fanout_broadcasts_to_multiple_subscribers() {
        let hub = EventHub::new(16);
        let mut rx1 = hub.subscribe();
        let mut rx2 = hub.subscribe();
        assert_eq!(hub.subscriber_count(), 2);

        hub.publish(
            "sess-1",
            RuntimeEvent::TextDelta {
                text: "hi".into(),
            },
        );

        let e1 = rx1.recv().await.unwrap();
        let e2 = rx2.recv().await.unwrap();
        assert_eq!(e1.session_id, "sess-1");
        assert_eq!(e2.session_id, "sess-1");
    }
}
