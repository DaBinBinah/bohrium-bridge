import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createProvider } from "../src/provider.mjs"
import { DAILY_URL, runDaily } from "../src/daily.mjs"
import { executeTasks, readPanel, taskCenter } from "../src/tasks.mjs"

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "bridge-test-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

const pending = type => ({ type, ready: true, done: false })
const done = type => ({ type, ready: false, done: true })
const signal = new AbortController().signal

test("the page adapter submits via the product form and rejects an unexpected destination", async () => {
  let destination
  const calls = []
  const tab = {
    goto(url) { destination ??= url },
    url: () => destination,
    locator() {
      return { waitFor() {}, fill(value) { calls.push(value) } }
    },
    getByRole() {
      return { count: () => 1, click() { calls.push("send") } }
    },
  }
  const center = taskCenter({ context: () => ({ newPage: () => tab }) })
  const submit = () => center.submit("writing", "写作需求", null, () => calls.push("reserve"))
  await submit()
  assert.equal(destination, "https://www.bohrium.com/academic-writing")
  destination = "https://example.com/academic-writing"
  await assert.rejects(submit())
  assert.deepEqual(calls, ["写作需求", "reserve", "send"])
})

test("the panel distinguishes mobile from desktop, and waits for the claim to settle", () => {
  const row = (...selectors) => ({
    querySelector: selector => selectors.includes(selector),
    classList: { contains: name => selectors.includes(name) },
  })
  const rows = [
    row(".task-icon.app", ".task-icon.client", "a.task-action"),
    row(".task-icon.client", "is-settled-row"),
    row(".task-icon.web", "[data-daily-task-key]"),
  ]
  const root = { closest: () => null, querySelector: () => null, querySelectorAll: () => rows }
  const doc = { querySelector: () => root }
  const read = options => readPanel(options, doc, new URL(DAILY_URL))
  assert.equal(read({ afterClaim: true }), false)
  rows[2] = row(".task-icon.web", "a.task-action")
  const { tasks } = read({ afterClaim: true })
  assert.deepEqual(tasks.map(item => item.type), ["app", "client", "web"])
  assert.equal(tasks[1].done, true)
  assert.equal(tasks[2].ready, true)
})

test("the card uses interactive mode while the scheduler uses the selected account in background", async () => {
  const calls = []
  const { auth } = createProvider(null, { cardActions: true }, async (key, options) => {
    calls.push([key, options.manual])
    return { outcome: "done", message: "5/5" }
  })
  const getAuth = async () => ({ type: "api", key: "Bearer mock-only" })
  assert.deepEqual(await auth.action(getAuth, {}, { id: "run_daily" }), { message: "5/5" })
  assert.equal((await auth.checkin(getAuth)).outcome, "done")
  assert.deepEqual(calls, [["mock-only", true], ["mock-only", false]])
})

test("first login is interactive, profiles are separate, captcha and duplicate runs don't claim", async t => {
  const root = await sandbox(t)
  const modes = []
  let closed = 0
  let login = true
  let captcha = false
  const page = {
    async goto(url) { assert.equal(url, DAILY_URL) },
    url: () => DAILY_URL,
    locator(selector) {
      assert.match(selector, /daily-login/)
      return { last: () => ({ click() { login = false } }) }
    },
    async waitForFunction(fn, options) {
      assert.equal(fn, readPanel)
      if (options.waitForLogin) assert.equal(login, false)
      return { jsonValue: () => login ? { login } : captcha ? { captcha } : { tasks: [done("web")] } }
    },
  }
  const deps = {
    root,
    async launch(folder, manual) {
      assert.ok(!folder.includes("mock-only"))
      modes.push(manual)
      return { pages: () => [page], setDefaultTimeout() {}, async close() { closed++ } }
    },
  }
  const run = (manual, key = "mock-only") => runDaily(key, { manual }, deps)
  assert.equal((await run(false)).outcome, "ineligible")
  const first = run(true)
  assert.match((await run(true)).message, /正在执行/)
  assert.equal((await first).outcome, "done")
  assert.equal((await run(false, "other")).outcome, "ineligible")
  captcha = true
  assert.equal((await run(false)).outcome, "captcha")
  assert.deepEqual(modes, [true, false])
  assert.equal(closed, 2)
})

test("claims once, submits only relevant tasks, verifies delayed completion and skips repeats", async t => {
  const folder = await sandbox(t)
  await writeFile(join(folder, "web.txt"), "如何报告置信区间？")
  const state = { tasks: [pending("web"), pending("writing"), pending("reading"), pending("client"), pending("app")] }
  const calls = []
  let refreshes = 0
  const center = {
    async claim() { calls.push("claim"); return state },
    async submit(type, prompt, paper, reserve) {
      await reserve()
      calls.push(type)
      if (type === "web") assert.equal(prompt, "如何报告置信区间？")
      if (type === "reading") assert.equal(paper, join(folder, "paper.pdf"))
    },
    async pause() {},
    async refresh() {
      if (++refreshes >= 2) state.tasks[0] = done("web")
      return state
    },
  }
  const first = await executeTasks(center, { tasks: [{ unclaimed: true }] }, folder, signal)
  assert.equal(first.outcome, "claimed")
  assert.equal(refreshes, 3)
  assert.match(first.message, /1\/5.*写作待确认.*paper.pdf.*客户端.*App/)
  assert.deepEqual(calls, ["claim", "web", "writing"])
  await writeFile(join(folder, "paper.pdf"), "%PDF-1.7")
  const repeated = await executeTasks(center, state, folder, signal)
  assert.equal(repeated.outcome, "ineligible")
  assert.match(repeated.message, /写作今日已尝试/)
  assert.deepEqual(calls, ["claim", "web", "writing", "reading"])
})

test("failure before submission can retry, uncertain delivery never duplicates or implies completion", async t => {
  const folder = await sandbox(t)
  const state = { tasks: [pending("web")] }
  let sends = 0
  const center = {
    async submit(type, prompt, paper, reserve) {
      if (++sends === 2) await reserve()
      throw new Error("sensitive data")
    },
    async pause() {},
    async refresh() { return state },
  }
  const run = () => executeTasks(center, state, folder, signal)
  assert.equal((await run()).outcome, "failed")
  const uncertain = await run()
  assert.match(uncertain.message, /0\/1/)
  assert.doesNotMatch(uncertain.message, /sensitive/)
  assert.equal((await run()).outcome, "ineligible")
  assert.equal(sends, 2)
})

test("empty, complete and verification-required lists are distinct and don't submit", async t => {
  const folder = await sandbox(t)
  const run = state => executeTasks({}, state, folder, signal)
  assert.equal((await run({ tasks: [] })).outcome, "inactive")
  assert.equal((await run({ tasks: [done("web"), done("app")] })).outcome, "done")
  const center = { claim: async () => ({ captcha: true }) }
  assert.equal((await executeTasks(center, { tasks: [{ unclaimed: true }] }, folder, signal)).outcome, "captcha")
})
