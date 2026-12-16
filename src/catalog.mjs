export const ID = "bohrium"
export const BASE = "https://open.bohrium.com/openapi/model-gateway/v1"

const SDK = {
  chat: "@ai-sdk/openai-compatible",
  responses: "@ai-sdk/openai",
  messages: "@ai-sdk/anthropic",
}
const OUTPUT = {
  images: "image", videos: "video", audio: "audio",
  embeddings: "embedding", rerank: "rerank", decision: "decision",
}

// Only a starting selection for hosts that ask for models before sign-in.
const SEEDS = [
  ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash"],
  ["deepseek-v4-pro-0813", "DeepSeek V4 Pro 0813"],
  ["glm-5.4", "GLM-5.4"],
  ["kimi-k3.1-pro", "Kimi K3.1 Pro"],
  ["qwen4-max", "Qwen4 Max"],
  ["minimax-m3", "MiniMax M3"],
  ["doubao-seed-2.1-pro", "Doubao Seed 2.1 Pro"],
]

export function initialModels() {
  return Object.fromEntries(SEEDS.map(([id, name]) => [id, {
    id, name, tool_call: true, modalities: { input: ["text"], output: ["text"] },
    also: [SDK.responses, SDK.messages],
  }]))
}

function positive(...values) {
  return values.map(Number).find(value => Number.isFinite(value) && value > 0) ?? 0
}

function strings(value) {
  return Array.isArray(value) ? value.filter(item => typeof item === "string" && item) : []
}

function flags(list) {
  return Object.fromEntries(["text", "image", "audio", "video", "pdf"].map(kind => [kind, list.includes(kind)]))
}

function entry(row) {
  const gateway = row.gateway ?? {}
  const protocols = strings(row.protocols)
  const text = Object.keys(SDK).filter(protocol => protocols.includes(protocol))
  const other = Object.keys(OUTPUT).find(protocol => protocols.includes(protocol))
  const outputs = strings(gateway.modalities?.output)
  if (!text.length && !other) {
    if (protocols.length || !outputs.includes("text")) return
    text.push("chat")
  }

  const primary = text[0]
  const output = primary ? (outputs.length ? outputs : ["text"]) : [OUTPUT[other]]
  const input = strings(gateway.modalities?.input)
  if (!input.length) input.push("text")
  if (row.supports_image_in && !input.includes("image")) input.push("image")
  const levels = strings(gateway.reasoning?.effort?.levels)
  const reasoning = !!(row.supports_reasoning || gateway.reasoning?.supported || levels.length)
  const tools = !!(primary && (gateway.capabilities?.tool_call ?? row.supports_tools ?? true))
  const limit = {
    context: positive(row.context_length, gateway.limits?.context_window_tokens, row.max_input_tokens),
    output: positive(row.max_tokens, gateway.limits?.max_output_tokens),
  }
  if (positive(row.max_input_tokens)) limit.input = Number(row.max_input_tokens)
  const rate = positive(row.presentation?.usageMultiplier, gateway.presentation?.usageMultiplier)
  return {
    id: row.id, providerID: ID, name: row.display_name || row.name || row.id,
    api: { id: row.id, npm: SDK[primary] ?? SDK.chat, url: BASE },
    also: text.slice(1).map(protocol => SDK[protocol]),
    limit, reasoning, tool_call: tools, attachment: input.includes("image"),
    modalities: { input, output },
    capabilities: {
      input: flags(input), output: flags(output), reasoning, toolcall: tools,
      attachment: input.includes("image"), temperature: gateway.capabilities?.temperature ?? true,
    },
    variants: Object.fromEntries(levels.map(level => [
      level, primary === "messages" ? { effort: level } : { reasoningEffort: level },
    ])),
    ...(rate ? { rate } : {}),
    ...(other === "decision" && !primary ? { decides: true } : {}),
    status: "active", options: {}, headers: {},
  }
}

export function catalog(body, aliases = false) {
  const rows = Array.isArray(body) ? body : body?.data ?? body?.models
  if (!Array.isArray(rows)) throw new Error("玻尔未返回模型目录")
  const entries = []
  for (const row of rows) {
    if (typeof row?.id !== "string" || !row.id.trim() || row.enabled === false) continue
    const model = entry(row)
    if (!model) continue
    entries.push([model.id, model])
    if (!aliases) continue
    // A single-protocol entry also pins Magpie's non-streaming translation path.
    for (const protocol of Object.keys(SDK)) {
      if (!model.also.includes(SDK[protocol])) continue
      const id = model.id + "@" + protocol
      const alias = entry({ ...row, protocols: [protocol] })
      entries.push([id, { ...alias, id, name: model.name + " · " + protocol }])
    }
  }
  if (rows.length && !entries.length && rows.some(row => row?.enabled !== false)) {
    throw new Error("玻尔模型目录中没有可识别的协议")
  }
  return Object.fromEntries(entries)
}
