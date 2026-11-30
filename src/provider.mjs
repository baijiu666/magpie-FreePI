// free-pi 的固定事实：地址、请求头、免费模型表、图标。细节见 docs/protocol.md。

export const PROVIDER = "freepi"
export const PROVIDER_NAME = "free-pi"

/** 协议根地址。chat 在 /v1/chat/completions，账号/广告/登录都在根下。 */
export const ORIGIN = "https://api.freepi.ai"
/** magpie 的 provider.api / loader.baseURL。 */
export const BASE = `${ORIGIN}/v1`

export const SDK = "@ai-sdk/openai-compatible"

/** 上游 2026-11-18 要求最低 0.6.21；插件用 npm 最新 0.6.23。 */
export const CLIENT_VERSION = "0.6.23"

export const ME_TTL_MS = 60_000
export const CHAT_TIMEOUT_MS = 600_000
export const REQUEST_TIMEOUT_MS = 30_000

/** 必须与 package.json 的 magpie.icon 一致。 */
export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjggMTI4Ij48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9ImciIHgxPSIwIiB5MT0iMCIgeDI9IjEiIHkyPSIxIj48c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiM1YjhjZmYiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM3YzVjZmYiLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cmVjdCB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCIgcng9IjI4IiBmaWxsPSJ1cmwoI2cpIi8+PHRleHQgeD0iNjQiIHk9Ijg5IiBmb250LWZhbWlseT0iR2VvcmdpYSwgJ1RpbWVzIE5ldyBSb21hbicsIHNlcmlmIiBmb250LXNpemU9IjcyIiBmb250LXdlaWdodD0iNzAwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmaWxsPSIjZmZmIj4mIzk2MDs8L3RleHQ+PC9zdmc+"

/** 官方 CLI 的模型事实与静态兜底，见 docs/protocol.md「模型目录」。 */
export const CLI_CONTEXT_WINDOW = 200_000
export const CLI_MAX_OUTPUT = 32_768
export const CONSENT_VERSION = "4"

/** 实测/站点确认的多模态输入；没列出的模型一律 text-only。 */
export const MODEL_INPUTS = Object.freeze({
  "deepseek-v4.1-flash": ["text", "image"],
  "glm-5.3-flash": ["text", "image", "video"],
  "kimi-k3.1-pro": ["text", "image", "video"],
  "mimo-v2.6-flash": ["text", "image", "audio", "video"],
})

export const MODEL_DEFS = Object.freeze([
  { id: "particle", name: "Particle-1", free: true, default: true },
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", free: true },
  { id: "glm-5.3-flash", name: "GLM 5.3 Flash", free: true },
  { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", free: true },

  { id: "abliterated-large-flash", name: "Abliterated Large Flash · Defense", rate: "x20" },
  { id: "abliterated-large-v2", name: "Abliterated Large V2 · Defense", rate: "x60" },
  { id: "deepseek-v4.1-flash-1017-ultrafast", name: "DeepSeek V4.1 Flash 600tps", rate: "x1.6" },
  { id: "deepseek-v4.1-flash-abliterated", name: "DeepSeek V4.1 Flash Abliterated · Defense", rate: "x20" },
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", rate: "x5.9" },
  { id: "gemini-4-carbon", name: "Gemini 4 Carbon", rate: "x19" },
  { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", rate: "x14" },
  { id: "gemini-4-neon", name: "Gemini 4 Neon", rate: "x29" },
  { id: "gemma-4-uncensored", name: "Gemma 4 Uncensored · Defense", rate: "x20" },
  { id: "glm-4.7-flash-heretic", name: "GLM 4.7 Flash Heretic · Defense", rate: "x20" },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", rate: "x51" },
  { id: "gpt-oss-20b", name: "GPT-OSS 20B", rate: "x0.3" },
  { id: "hy4-flash", name: "Hy4 Flash", rate: "x0.2" },
  { id: "inkling-2-mini", name: "Inkling 2 Mini", rate: "x0.7" },
  { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro · premium credits", rate: "x22" },
  { id: "ling-3.0-flash", name: "Ling 3.0 Flash", rate: "x0.2" },
  { id: "ling-3.1-flash", name: "Ling 3.1 Flash", rate: "x0.4" },
  { id: "mimo-v2.6-flash", name: "MiMo V2.6 Flash (Xiaomi)", rate: "x0.8" },
  { id: "qwen3.5-35b-darkbloom", name: "Qwen3.5 35B (Darkbloom)", rate: "x2.1" },
  { id: "qwen3.6-plus-uncensored", name: "Qwen 3.6 Plus Uncensored · Defense", rate: "x37" },
  { id: "qwen3.7-flash", name: "Qwen 3.7 Flash", rate: "x0.9" },
  { id: "solar-mini-4", name: "Solar Mini 4", rate: "x0.4" },
  { id: "solar-pro-4", name: "Solar Pro 4", rate: "x1.2" },
  { id: "uncensored-1.2", name: "Uncensored 1.2 · Defense", rate: "x20" },
])

export function modelEntry(def) {
  const inputs = MODEL_INPUTS[def.id] ?? ["text"]
  const flags = {
    text: inputs.includes("text"),
    image: inputs.includes("image"),
    audio: inputs.includes("audio"),
    video: inputs.includes("video"),
    pdf: inputs.includes("pdf"),
  }
  const attachment = flags.image || flags.audio || flags.video || flags.pdf

  return {
    id: def.id,
    name: def.name || def.id,
    api: { id: def.id, url: BASE, npm: SDK },
    status: "active",
    free: def.free === true,
    ...(def.rate ? { rate: def.rate } : {}),
    ...(def.default ? { default: true } : {}),
    limit: { context: CLI_CONTEXT_WINDOW, output: CLI_MAX_OUTPUT },
    // config 静态表读 tool_call，provider.models 读 toolcall。两个都写。
    tool_call: true,
    toolcall: true,
    attachment,
    modalities: { input: [...inputs], output: ["text"] },
    capabilities: {
      temperature: true,
      reasoning: true,
      toolcall: true,
      attachment,
      input: { ...flags },
      output: { text: true },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  }
}

function modelEntries() {
  const out = {}
  for (const def of MODEL_DEFS) out[def.id] = modelEntry(def)
  return out
}

export function modelsForConfig() {
  return modelEntries()
}

export const modelsForProvider = modelsForConfig

export function stripModelPrefix(model) {
  const raw = String(model ?? "").trim()
  return raw.startsWith(`${PROVIDER}/`) ? raw.slice(PROVIDER.length + 1) : raw
}
