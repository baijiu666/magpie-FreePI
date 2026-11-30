// magpie 插件入口：只装配钩子，协议事实见 docs/protocol.md。

import { createRequire } from "node:module"

import {
  BASE,
  CONSENT_VERSION,
  ICON,
  PROVIDER,
  PROVIDER_NAME,
  SDK,
  modelsForConfig,
  modelsForProvider,
} from "./src/provider.mjs"
import { completeLogin, startDeviceFlow, tokenOf } from "./src/auth.mjs"
import { createClient } from "./src/client.mjs"
import { createAdKeeper } from "./src/ads.mjs"
import { createUsageReader } from "./src/usage.mjs"
import { createCatalogReader } from "./src/catalog.mjs"
import { createRelay } from "./src/relay.mjs"
import { CODES, errorResponse } from "./src/errors.mjs"

const VERSION = createRequire(import.meta.url)("./package.json").version

function errorText(error) {
  return String(error?.message ?? error ?? "登录失败")
}

export const FreePiPlugin = async (_ctx = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  const client = createClient({ fetchImpl })
  // 日志可选：宿主没给就静默，测试时可以注入。
  const adKeeper = createAdKeeper({ client, fetchImpl, logger: options?.logger })
  const usageReader = createUsageReader({ client, adKeeper })
  const catalogReader = createCatalogReader({ client })
  const complete = (token) => completeLogin(token, { client, adKeeper })
  // 两种登录方式只差「怎么拿到 token」；callback 的 try/catch 只写一份。
  const loginCallback = (loadToken) => async (_value, { signal } = {}) => {
    try {
      return await complete(await loadToken(signal))
    } catch (error) {
      return { type: "failed", error: errorText(error) }
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // 用户已经在 plugins.json 里配了 provider 段落就完全不动它。
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: SDK,
        api: BASE,
        // 未登录也必须有内容，否则界面显示 0 models。
        models: modelsForConfig(),
        searches: false,
      }
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      // 服务端硬限制：同一账号同时只跑 1 个请求；多账号由 magpie 并发调度。
      maxConcurrency: 1,

      methods: [
        {
          type: "oauth",
          label: "GitHub 设备码登录（推荐）",
          /** 发起设备码只打一次 POST；等待用户全在 callback 的轮询里。 */
          async authorize() {
            const flow = await startDeviceFlow({ client })
            // CLI 先提交 consent 再轮询；consent 与用户打开 GitHub 并行。
            const consent = client.consent(flow.sessionId, CONSENT_VERSION)
            consent.catch(() => {})
            return {
              url: flow.verificationUriComplete || flow.verificationUri,
              opened: false,
              method: "auto",
              instructions: flow.userCode
                ? `已打开 GitHub 授权页：输入代码 ${flow.userCode} 并确认。授权后会自动完成登录，不需要回来粘贴任何东西。`
                : "请在打开的 GitHub 页面完成授权；完成后会自动登录。",
              callback: loginCallback(async (signal) => {
                const res = await consent
                if (res.status !== 200) {
                  throw new Error(`提交 free-pi 条款同意失败：HTTP ${res.status}`)
                }
                return flow.waitForToken({ signal })
              }),
            }
          },
        },

        {
          type: "oauth",
          label: "粘贴 Bearer token",
          get prompts() {
            return [{
              type: "text",
              key: "token",
              message: "粘贴 free-pi 的 Bearer token",
              placeholder: "eyJhbGciOiJIUzI1NiJ9...",
              validate: (value) => (String(value ?? "").trim().length >= 20 ? undefined : "token 太短"),
            }]
          },
          async authorize(inputs) {
            const token = String(inputs?.token ?? "").trim()
            if (!token) throw new Error("token 为空")
            return {
              // 空 url + opened: true 阻止宿主打开 about:blank。
              url: "",
              opened: true,
              method: "auto",
              instructions: "正在向 free-pi 验证 token…",
              callback: loginCallback(async () => token),
            }
          },
        },
      ],

      // token 是 90 天 JWT，上游没有 refresh_token / 续期端点，所以不实现 refresh。

      async loader(getAuth) {
        const auth = await getAuth()
        const loaderBase = {
          baseURL: BASE,
          // 鉴权头由 fetch 自己加（oauth 读 access，api 读 key）。
          apiKey: "",
          headers: { "user-agent": `magpie-freepi/${VERSION}` },
        }
        if (!tokenOf(auth)) {
          return {
            ...loaderBase,
            fetch: async () => errorResponse(401, CODES.signInRequired, "还没有登录 free-pi"),
          }
        }
        // CLI 的 session_start：首次加载就取一条 launch banner。
        adKeeper.kick(auth)

        return {
          ...loaderBase,
          fetch: createRelay({ getAuth, client, adKeeper, catalogReader }),
        }
      },

      async usage(getAuth) {
        let auth
        try {
          auth = await getAuth()
        } catch {
          return { error: "读取登录态失败", windows: [] }
        }
        return usageReader.read(auth)
      },
    },

    provider: {
      id: PROVIDER,
      async models(_fallback, { auth } = {}) {
        if (auth && tokenOf(auth)) {
          adKeeper.kick(auth)
          // 官方 CLI 的目录：GET /client-version。失败才回静态兜底。
          const models = await catalogReader.read(auth)
          if (models && Object.keys(models).length > 0) return models
        }
        return modelsForProvider()
      },
    },
  }
}
