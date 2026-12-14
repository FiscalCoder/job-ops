// Times waits for the autopilot tab: Chrome slows a hidden tab's own timers, not a worker's.
self.onmessage = ({ data: { id, ms } }) => setTimeout(() => self.postMessage(id), ms);
