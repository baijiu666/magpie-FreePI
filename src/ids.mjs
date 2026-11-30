export function newTurnId(now = Date.now) {
  return globalThis.crypto?.randomUUID?.() || `turn-${now()}`
}
