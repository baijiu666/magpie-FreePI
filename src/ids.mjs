// src/ids.mjs —— 只放需要跨模块统一的 id 生成。

/** 官方 CLI 的 turn id 是 UUID；没有 crypto 时退化成时间戳。 */
export function newTurnId(now = Date.now) {
  return globalThis.crypto?.randomUUID?.() || `turn-${now()}`
}
