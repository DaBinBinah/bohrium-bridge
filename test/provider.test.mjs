import { test } from "node:test"
import assert from "node:assert/strict"
import * as plugin from "../index.mjs"
import { createProvider } from "../src/provider.mjs"
import { BASE } from "../src/catalog.mjs"

const auth = { type: "api", key: "sample-key" }
const getAuth = async () => auth
const model = {
  id: "fixture", protocols: ["responses", "messages", "chat"],
  context_length: 1000000, max_tokens: 32768, max_input_tokens: 900000,
  gateway: {
    modalities: { input: ["text", "image"], output: ["text"] },
    capabilities: { tool_call: true },
    reasoning: { supported: true, effort: { levels: ["low", "high"] } },
  },
}
const modelList = () => Response.json({ data: [model] })
const post = (payload, headers) => ({ method: "POST", headers, body: JSON.stringify(payload) })
const chat = BASE + "/chat/completions"

test("one plugin registers a consistent provider without overwriting user settings", async () => {
  assert.deepEqual(Object.keys(plugin), ["BohriumBridgePlugin"])
  const hooks = await plugin.BohriumBridgePlugin()
  const config = { provider: { bohrium: { name: "Custom", models: { mine: {} } } } }
  await hooks.config(config)
  assert.equal(hooks.provider.id, "bohrium")
  assert.equal(hooks.auth.provider, hooks.provider.id)
  assert.equal(config.provider.bohrium.name, "Custom")
  assert.ok(config.provider.bohrium.models.mine)
  assert.ok(config.provider.bohrium.models["deepseek-v4.1-flash"])
  assert.deepEqual(await hooks.auth.loader(async () => undefined), {})
  for (const option of hooks.auth.options) assert.match(option.key, /^[a-z0-9_-]{1,40}$/)
})

test("portal login verifies keys and never displays upstream secrets", async () => {
  const hooks = createProvider((url, init) => {
    assert.equal(url, BASE + "/models")
    if (init.headers.authorization === "Bearer sample-key") return modelList()
    return new Response("do not expose", { status: 401 })
  })
  const flow = await hooks.auth.methods[0].authorize()
  assert.equal(flow.method, "code")
  assert.deepEqual(await flow.callback(" Bearer sample-key "), { type: "success", key: auth.key })
  for (const value of [undefined, "", "x=y; other=bad", "invalid"]) {
    const result = await flow.callback(value)
    assert.equal(result.type, "failed")
    assert.ok(result.error)
    assert.doesNotMatch(result.error, /do not expose/)
  }
})

test("live models declare all native SDKs and opt-in aliases use the upstream id", async () => {
  let enabled = false
  const { provider } = createProvider(modelList, {
    option(id, key) {
      assert.equal(id, "bohrium")
      assert.equal(key, "protocol_aliases")
      return enabled
    },
  })
  const result = await provider.models({}, { auth })
  assert.deepEqual(Object.keys(result), ["fixture"])
  const item = result.fixture
  assert.equal(item.api.npm, "@ai-sdk/openai-compatible")
  assert.deepEqual(item.also, ["@ai-sdk/openai", "@ai-sdk/anthropic"])
  assert.equal(item.capabilities.input.image, true)
  assert.equal(item.capabilities.toolcall, true)
  assert.deepEqual(item.limit, { context: 1000000, output: 32768, input: 900000 })
  assert.deepEqual(item.variants.high, { reasoningEffort: "high" })
  enabled = true
  const aliases = await provider.models(getAuth)
  assert.equal(aliases["fixture@messages"].api.id, "fixture")
  assert.equal(aliases["fixture@messages"].api.npm, "@ai-sdk/anthropic")
  assert.deepEqual(aliases["fixture@messages"].variants.low, { effort: "low" })
  assert.equal(aliases["fixture@responses"].api.npm, "@ai-sdk/openai")
})

test("specialized models stay out of chat and disabled rows are omitted", async () => {
  const data = ["images", "videos", "audio", "embeddings", "rerank", "decision"].map(id => ({ id, protocols: [id] }))
  data.push({ ...model, enabled: false })
  const { provider } = createProvider(() => Response.json({ data }))
  const rows = await provider.models({}, { auth })
  assert.equal(Object.keys(rows).length, 6)
  assert.ok(rows.images.capabilities.output.image)
  assert.ok(rows.videos.capabilities.output.video)
  assert.ok(rows.audio.capabilities.output.audio)
  assert.ok(rows.decision.decides)
  for (const row of Object.values(rows)) assert.equal(row.capabilities.output.text, false)
})

test("catalog failures keep the last list but an expired key and an empty list are distinct", async () => {
  const previous = { models: { old: model } }
  for (const response of [new Response("bad"), Response.json({}), new Response("", { status: 503 })]) {
    const { provider } = createProvider(() => response)
    assert.equal(await provider.models(previous, { auth }), previous.models)
  }
  const expired = createProvider(() => new Response(null, { status: 401 }))
  await assert.rejects(expired.provider.models(previous, { auth }), { signIn: "expired" })
  const empty = createProvider(() => Response.json({ data: [] }))
  assert.deepEqual(await empty.provider.models(previous, { auth }), {})
})

test("per-account balances, zero photons and official card actions", async () => {
  const hooks = createProvider((url, init) => {
    assert.equal(url, "https://open.bohrium.com/openapi/v1/billing/balance")
    const photon = init.headers.authorization === "Bearer sample-key" ? 0 : 25
    return Response.json({ data: { photon, plan: "demo", balance: { amount: "4.50", currency: "CNY" } } })
  }, { cardActions: true })
  const [a, b] = await Promise.all([hooks.auth.usage(getAuth), hooks.auth.usage(async () => ({ ...auth, key: "second" }))])
  assert.deepEqual(a.windows.map(w => w.balance), [0, 4.5])
  assert.equal(b.windows[0].balance, 25)
  assert.equal(a.actions.length, 4)
  assert.equal(a.actions[0].id, "run_daily")
  assert.match(a.actions[0].confirm, /光子/)
  for (const action of a.actions.slice(1)) {
    const { url } = await hooks.auth.action(getAuth, {}, action)
    assert.match(new URL(url).hostname, /\.bohrium\.com$/)
    assert.ok(!new URL(url).searchParams.has("ref"))
  }
  await assert.rejects(hooks.auth.action(getAuth, {}, { id: "invalid" }))
})

test("billing denial alone does not sign out a model key", async () => {
  const hooks = createProvider(url => url.endsWith("/models") ? modelList() : new Response(null, { status: 401 }))
  const usage = await hooks.auth.usage(getAuth)
  assert.equal(usage.signIn, undefined)
  assert.equal(usage.windows[0].balance, undefined)
  assert.match(usage.plan, /1 个模型/)
})

test("native requests preserve tools, image inputs, history and explicit efforts", async () => {
  const sent = []
  let account = auth
  const hooks = createProvider((url, init) => {
    sent.push({ url, ...init, body: JSON.parse(init.body) })
    return Response.json({ choices: [{ message: { reasoning_content: "算" } }], usage: { total_tokens: 4 } })
  })
  const loader = await hooks.auth.loader(async () => account)
  const payload = {
    model: "bohrium/vendor/model", tools: [{ type: "function", function: { name: "weather" } }],
    messages: [
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] },
      { role: "tool", tool_call_id: "id1", content: "sunny" },
    ],
    reasoning_effort: "low",
  }
  const headers = { "x-api-key": "ignored", cookie: "ignored", "x-magpie-effort": "high" }
  const response = await loader.fetch(new Request(chat, post(payload, headers)))
  const result = await response.json()
  assert.equal(result.choices[0].message.reasoning, "算")
  assert.equal(result.usage.total_tokens, 4)
  assert.deepEqual(sent[0].body, { ...payload, model: "vendor/model" })
  assert.equal(sent[0].headers.get("authorization"), "Bearer sample-key")
  assert.equal(sent[0].redirect, "error")
  for (const key of Object.keys(headers)) assert.equal(sent[0].headers.has(key), false)
  account = { ...auth, key: "rotated" }
  await loader.fetch(BASE + "/messages", post({ model: "bohrium/fixture@messages" }, headers))
  await loader.fetch(BASE + "/responses", post({ model: "fixture" }, headers))
  assert.equal(sent[1].headers.get("authorization"), "Bearer rotated")
  assert.equal(sent[1].body.model, "fixture")
  assert.equal(sent[1].headers.get("anthropic-version"), "2023-06-01")
  assert.equal(sent[1].body.output_config.effort, "high")
  assert.equal(sent[2].body.reasoning.effort, "high")
})

function stream(text) {
  const bytes = new TextEncoder().encode(text)
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  })
  return new Response(body, { headers: { "content-type": "text/event-stream" } })
}

test("fragmented SSE keeps UTF-8, tool arguments and one DONE", async () => {
  const deltas = [{ reasoning_content: "推理" }, ...['{"city":', '"杭州"}'].map(args => ({
    tool_calls: [{ index: 0, function: { arguments: args } }],
  }))]
  const chunks = deltas.map(delta => "data: " + JSON.stringify({ choices: [{ delta }] }))
  const text = [": heartbeat", ...chunks, "data: [DONE]", ""].join("\r\n\r\n")
  const loader = await createProvider(() => stream(text)).auth.loader(getAuth)
  const response = await loader.fetch(chat, post({ stream: true }))
  const frames = (await response.text()).trim().split("\n\n")
  assert.equal(frames.pop(), "data: [DONE]")
  const [thought, ...tools] = frames.map(f => JSON.parse(f.slice(6)).choices[0].delta)
  assert.equal(thought.reasoning, "推理")
  assert.equal(tools.map(d => d.tool_calls[0].function.arguments).join(""), '{"city":"杭州"}')
})

test("errors honor HTTP and the first SSE event without echoing sensitive fields", async () => {
  for (const [status, response] of [
    [429, stream(': heartbeat\n\ndata: {"error":{"code":"quota_exceeded","message":"private"}}\n\n')],
    [503, Response.json({ error: { code: "model.unavailable" } })],
    [401, new Response("private", { status: 401 })],
    [502, stream("data: malformed\n\n")],
  ]) {
    const loader = await createProvider(() => response).auth.loader(getAuth)
    const result = await loader.fetch(chat, post({ stream: true }))
    assert.equal(result.status, status)
    assert.doesNotMatch(await result.text(), /private/)
  }
})

test("reject foreign destinations, invalid payloads, and unsupported paths before sending", async () => {
  let calls = 0
  const loader = await createProvider(() => { calls++ }).auth.loader(getAuth)
  for (const url of ["https://example.com/chat/completions", BASE + "/unknown", BASE + "/../balance"]) {
    assert.equal((await loader.fetch(url, post({}))).status, 400)
  }
  assert.equal((await loader.fetch(chat, post(null))).status, 400)
  assert.equal(calls, 0)
})

test("reader cancellation reaches the upstream after the first event without waiting for EOF", async () => {
  let cancelled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('event: message_start\ndata: {"type":"message_start"}\n\n'))
    },
    cancel() { cancelled = true },
  })
  const loader = await createProvider(() => new Response(body, {
    headers: { "content-type": "text/event-stream" },
  })).auth.loader(getAuth)
  const response = await loader.fetch(BASE + "/messages", post({ stream: true }))
  const reader = response.body.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: message_start/)
  await reader.cancel()
  assert.ok(cancelled)
})
