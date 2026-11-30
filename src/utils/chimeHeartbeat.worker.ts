// Background Web Worker heartbeat for 15-minute chime & live slot boundary detection.
// Unlike main-thread setInterval, Web Worker timers are not throttled to 1-minute delays in unfocused tabs.

const HEARTBEAT_MS = 2500;

setInterval(() => {
  self.postMessage({ type: 'heartbeat', nowMs: Date.now() });
}, HEARTBEAT_MS);
