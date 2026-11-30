# free-pi 协议事实

来源：2026-11-12 起对 api.freepi.ai 与 free-pi-cli 0.6.23 的实测与逆向。

## 通道形状

- 上游是 OpenAI 兼容的反代。免费额度靠两个额外动作维持：
  看广告并上报曝光；同一账号同时只允许一个请求，卡住时 `POST /session/reset`。
- 插件把这两件事都放在进程内完成，不再需要 freepi-proxy 的 Python 进程。
- 上游没有 `/v1/models`（实测 404），模型表必须静态写死，或从
  `GET /client-version` 动态拉。

## 端点与请求头

```
POST /auth/github/device   → { session_id, user_code, verification_uri, ... }
POST /auth/token           → { token } / { code: "authorization_pending" }
GET  /me                   → 额度、tier、handle
GET  /client-version       → 官方 CLI 的模型目录
POST /auth/consent         → { session_id, consent_version }
GET  /ads/next?slot=…      → 一条广告
POST /ads/impression       → 上报曝光（保活的关键一步）
POST /session/reset        → 释放卡住的并发会话
POST /v1/chat/completions  → OpenAI 兼容对话（流式/非流式）
```

- 请求头按 free-pi-cli 0.6.23：`/ads/next` 带 `x-client-version` / `x-client-os` /
  `x-client-arch` / `x-client-timezone` / `x-client-locale`；chat 的 provider 头
  由 relay 统一加：`x-session-id` / `x-client-version` / `x-ad-context: none` /
  `x-turn-id`；`/me`、`/auth`、`/session/reset` 只带必要的 authorization。
- 官方客户端版本：上游 2026-11-18 要求最低 0.6.21，插件用 npm 最新 0.6.23。
  升级时先改 `CLIENT_VERSION`，再重新跑 `scripts/probe-live.mjs`。

## 登录

- 只有一种凭据：Bearer token（JWT，90 天）。没有 refresh_token、没有续期端点。
- token 过期后 `/me` 或对话返回 401，magpie 会标记账号并提示重新登录。
- 设备码流程：`POST /auth/github/device` 发起，callback 轮询 `/auth/token`。
  上游的 pending 不是错误：`authorization_pending` / `slow_down` 继续等；
  `expired_token` / `access_denied` / `invalid_grant` 立即失败。
- CLI 的顺序是先提交 consent 再轮询。consent 与用户打开 GitHub 并行，
  不阻塞把授权 URL 交给 magpie。`consent_version=4`。
- 轮询时其它非 200（含上游偶发 5xx）继续等，直到设备码过期。
- `consent_required`（401）表示 consent 没有记录；重新登录会重新提交。

## 广告保活

free-pi-cli 0.6.23 的真实行为（pi-ads）：

- session start → 取一条 launch banner 并上报 impression。
- 启动后的第一条用户消息复用 launch banner（60 分钟内、同一 token），不重复取。
- 之后每个新用户消息 → 取一条 banner 并上报 impression。
- 每 5 个 turn（默认 `AD_INLINE_TURN_FREQUENCY=5`）→ 取一条 inline 广告。
- banner 是 Gravity 时跳过 inline（同一轮只展示一个第三方广告）。
- 没有「每 150 秒」的定时器。150 秒是旧 Python 反代的经验值。
- Gravity 广告先 GET 一次 `imp_url`，再上报 impression 并把 `imp_fired` 设为 true；
  其它来源不碰 `imp_url`，`imp_fired` 省略。失败不影响保活。
- 只取 next 不上报 impression 不算看完；impression 是保活完成的判据。
- 每个 turn 的 `x-turn-id` 是 UUID；没有 `crypto` 时退化为 `turn-<时间戳>`。

插件没有终端 UI，所以 turn 按 magpie 的一次用户请求计：relay 看到请求体最后
一条消息是 user 时调用 `noteUserTurn`，tool 续轮不重复刷广告。宿主重试同一 body
时用 60 秒指纹去重，不重复计 turn。

## 模型目录

`GET /client-version` 返回：

```
{ min, latest, model, models: [{ id, name, display_name, free, usage_x,
  section?, note?, unavailable?, stats_id? }], fusion, experiments }
```

- 这是 free-pi-cli 0.6.23 真正用的目录，不是 freepi.ai/models 的网页表。
- CLI 的默认是 `models[0]`（第一条非 defense）；目录顺序变了也跟着变。
- `unavailable: true` 的模型不列，免得用户选中必报错。
- 目录一天变不了几次。缓存 10 分钟；失败后 30 秒内直接回兜底。
- 静态兜底 `MODEL_DEFS` 与 2026-11-22 的可用模型一致（28 个）。
  `free=true` 只给 Free Unlimited 的 4 个；`rate` 是官方 `usage_x`。
- provider 配置固定：上下文 200,000、输出 32,768、reasoning=true。
  工具由 agent 统一提供，cost 全 0（真正的成本是 credits）。
- input 模态不照抄 CLI 的 `["text"]`：CLI 的 agent 走单独的 vision 工具，
  把模型请求固定成 text；magpie 直接透传图片，所以按实测/站点详情页标：
  `deepseek-v4.1-flash` / `glm-5.3-flash` / `kimi-k3.1-pro` / `mimo-v2.6-flash`
  支持图片。
- `display_name` 可能带 `· Free Unlimited: limited time`、`· ~Nx usage`、
  `· unavailable` 等后缀。插件清掉后缀，再把 `section` / `note` 拼回名字。
- 目录缓存过期后先返回旧表，后台刷新；刷新失败仍用旧表。

## 对话转发与重试

- 200 的 Response 原样交回。流式 body 一个字都不读，避免把 SSE 读干。
- 409 `concurrent_session` → `/session/reset` 后重试。
- 429 `concurrent` → 短退避重试。`retry-after` 超过 2 秒就直接回 429，
  让宿主换号；插件不在进程内睡很久。
- 402/403 `ads_required` → 同步补看广告后重试，只补一次。
- 401 → 回 `session_expired`，让 magpie 标记这个账号。
- 403 且 code 是 `model_requires_credits` / `premium_allowance` / `reward_required`
  → 账号级可重试，映射成 429，换一个账号就能跑。
- 402 且不是 `ads_required` → 免费额度用尽，映射成 429。
- 426 / `upgrade_required` → 503，提示更新插件版本。
- 其它错误按上游原文透传，保留厂商 message 与状态码。
- 重试都在同一个账号内完成。换账号是 magpie 的事。
- 不支持的端点回 501，不能用 404（会被当成模型不存在而搁置模型）。

## 额度卡片（宿主契约）

- 有 `used` 的窗口参与路由排序；只有 `balance` 的窗口不参与路由。
- 没有额度字段时返回空 `windows`，不发占位窗口。
- `resetsAt` 必须是 ISO 字符串或数字。`refill_at` 已经是 ISO；解析失败就整条不写。
- `/me` 字段：`allowance_credits` / `remaining_credits_today` / `refill_at` / `handle` /
  `tier`。额度缓存 60 秒，同 token 并发合并。
- `/me` 的 `user_id` 是 UUID；`handle` 是显示名。

## 宿主契约（插件侧）

- `config`：用户已在 plugins.json 配了 provider 段就不覆盖它。未登录时也要给
  `models`，否则界面显示 0 models。
- 粘贴 token 分支用空 `url` + `opened: true`，阻止宿主打开 `about:blank`。
- `loader` 的 `apiKey` 留空；`authorization` 由插件 `fetch` 自己加。
- oauth 登录结果必须有 `refresh` 字段，值可以是空串；宿主靠它判断 oauth 账号。
- `getAuth()` 可能返回 oauth（`access`）或 api（`key`），两种都读。
- config 的静态表读 `tool_call`，`provider.models` 读 `toolcall`；两个字段都写。
- `ICON` 必须与 package.json 的 `magpie.icon` 一致。
- OpenAI SDK 传 body 可能是 string / Uint8Array / ArrayBuffer / ReadableStream / Request。

## 错误语义

- 每个出口都带 status + code + 有信息量的 message。
- 上游 code 可能在顶层 `code`，也可能在 `error.code`。
- 登录失效才用 401；模型级错误用 404，不拿 401 顶。
- 超时 / 连不上落 503 / 504（可重试），不落 502（宿主不换号）。
- 词表与出口见 ERROR-CODES.md。
