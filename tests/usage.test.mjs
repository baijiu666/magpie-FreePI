import test from "node:test"
import assert from "node:assert/strict"

import { buildUsage, toIso } from "../src/usage.mjs"

const ME = {
  user_id: "uuid-1234",
  handle: "999AAAXXX",
  tier: "young",
  allowance_credits: 15_000,
  remaining_credits_today: 14_989,
  remaining_usd_today: 1.124,
  refill_at: "2026-11-13T00:00:00.000Z",
}

test("今日额度：used / amount / limit / display / resetsAt 都对", () => {
  const usage = buildUsage({
    auth: { accountId: "999AAAXXX" },
    me: ME,
  })

  assert.equal(usage.windows.length, 1)
  const quota = usage.windows[0]
  assert.equal(quota.name, "今日额度")
  assert.ok(Math.abs(quota.used - (11 / 15_000) * 100) < 1e-9)
  assert.equal(quota.amount, 11)
  assert.equal(quota.limit, 15_000)
  assert.equal(quota.unit, "积分")
  assert.equal(quota.balance, undefined)
  assert.equal(quota.display, "14,989 / 15,000 积分")
  assert.equal(quota.resetsAt, "2026-11-13T00:00:00.000Z")
  assert.equal(quota.aside, undefined)
  assert.equal(usage.user, "999AAAXXX")
  assert.equal(usage.plan, "young")
})

test("额度耗尽：used 给 100，不把耗尽账号排到队首", () => {
  const usage = buildUsage({
    me: { allowance_credits: 15_000, remaining_credits_today: 0 },
  })
  assert.equal(usage.windows[0].used, 100)
  assert.equal(usage.windows[0].amount, 15_000)
})

test("上限未知但有剩余：只给钱包窗口，不伪造 used", () => {
  const some = buildUsage({ me: { remaining_credits_today: 500 } })
  const window = some.windows[0]
  assert.equal(window.name, "今日额度")
  assert.equal(window.balance, 500)
  assert.equal(window.unit, "积分")
  assert.equal(window.display, "500 积分（上限未知）")
  assert.equal(window.used, undefined)
  assert.equal(window.amount, undefined)
  assert.equal(window.limit, undefined)
  assert.equal(window.aside, undefined)

  const zero = buildUsage({ me: { remaining_credits_today: 0 } })
  assert.equal(zero.windows[0].balance, 0)
  assert.equal(zero.windows[0].used, undefined)

  const zeroAllowance = buildUsage({ me: { allowance_credits: 0, remaining_credits_today: 7 } })
  assert.equal(zeroAllowance.windows[0].balance, 7)
  assert.equal(zeroAllowance.windows[0].used, undefined)
})

test("限额与剩余都未知：不画任何窗口", () => {
  for (const me of [undefined, {}, { allowance_credits: null, remaining_credits_today: null }]) {
    const usage = buildUsage({ me })
    assert.deepEqual(usage.windows, [], JSON.stringify(me))
  }

  const withUser = buildUsage({ auth: { accountId: "999AAAXXX" }, me: { handle: "999AAAXXX", tier: "young" } })
  assert.deepEqual(withUser.windows, [])
  assert.equal(withUser.user, "999AAAXXX")
  assert.equal(withUser.plan, "young")
})

test("只有给了 used 的窗口参与路由", () => {
  const full = buildUsage({ me: ME })
  assert.ok(Number.isFinite(full.windows[0].used))

  const wallet = buildUsage({ me: { remaining_credits_today: 42 } })
  assert.equal(wallet.windows[0].used, undefined)
  assert.equal(wallet.windows[0].aside, undefined)
})

test("refill_at 解析不了就不写 resetsAt，绝不把原样字符串塞进去", () => {
  const usage = buildUsage({ me: { allowance_credits: 10, remaining_credits_today: 5, refill_at: "not a date" } })
  assert.equal(usage.windows[0].resetsAt, undefined)
  const wallet = buildUsage({ me: { remaining_credits_today: 5, refill_at: "not a date" } })
  assert.equal(wallet.windows[0].resetsAt, undefined)
  assert.equal(toIso("2026-11-13T00:00:00.000Z"), "2026-11-13T00:00:00.000Z")
  assert.equal(toIso(1_764_000_000), new Date(1_764_000_000_000).toISOString())
})

test("钱包窗口也带 resetsAt", () => {
  const wallet = buildUsage({ me: { remaining_credits_today: 5, refill_at: "2026-11-13T00:00:00.000Z" } })
  assert.equal(wallet.windows[0].resetsAt, "2026-11-13T00:00:00.000Z")
})
