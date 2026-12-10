const TERMINAL = new Set(["done", "stopped", "error"]);

export function createRunLog() {
  let running = false;
  let events = [];
  const listeners = new Set();

  function record(event) {
    events.push(event);
    const index = events.length - 1;
    if (TERMINAL.has(event?.type)) running = false;
    for (const listener of [...listeners]) listener(event, index);
    return index;
  }

  return {
    isRunning: () => running,
    reserve() {
      if (running) return false;
      running = true;
      events = [];
      return true;
    },
    reset() {
      running = true;
      events = [];
    },
    clearHistory() {
      if (running) return false;
      events = [];
      return true;
    },
    record,
    snapshot() {
      return { running, events: events.slice() };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function isTerminalEvent(event) {
  return TERMINAL.has(event?.type);
}
