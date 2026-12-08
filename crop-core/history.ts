export type History<T> = {
  past: T[];
  present: T;
  future: T[];
};

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export function historyInit<T>(present: T): History<T> {
  return { past: [], present: clone(present), future: [] };
}

export function historyPush<T>(
  history: History<T>,
  next: T,
  limit = 50,
): History<T> {
  const past = history.past.concat([clone(history.present)]);
  const trimmed = past.length > limit ? past.slice(past.length - limit) : past;
  return { past: trimmed, present: clone(next), future: [] };
}

export function historyUndo<T>(history: History<T>): History<T> {
  if (history.past.length === 0) return history;
  const present = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present,
    future: [clone(history.present), ...history.future],
  };
}

export function historyRedo<T>(history: History<T>): History<T> {
  if (history.future.length === 0) return history;
  const present = history.future[0];
  return {
    past: history.past.concat([clone(history.present)]),
    present,
    future: history.future.slice(1),
  };
}

export function canUndo<T>(history: History<T>): boolean {
  return history.past.length > 0;
}

export function canRedo<T>(history: History<T>): boolean {
  return history.future.length > 0;
}
