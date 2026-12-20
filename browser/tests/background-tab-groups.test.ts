import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { installChrome, settle, waitFor } from "./helpers-chrome"

const state = installChrome()
const { TabGroups } = await import("../src/background/tabGroups")

const tg = new TabGroups()
let nextTab = 2000
let nextGroup = 100
function tabId(): number {
  return nextTab++
}
function groupId(): number {
  return nextGroup++
}

async function seed(
  sessionID: string,
  opts: {
    groupId?: number
    mainTabId?: number
    tabs?: Array<Record<string, any>>
    collapsed?: boolean
    title?: string
  } = {},
) {
  const gid = opts.groupId ?? groupId()
  const group = state.addGroup({
    id: gid,
    title: opts.title ?? "pi",
    collapsed: opts.collapsed ?? false,
  })
  const tabs = opts.tabs ?? [{ id: tabId(), url: "https://example.com", title: "Example" }]
  for (const tab of tabs) state.addTab({ groupId: gid, ...tab })
  const mainTabId = opts.mainTabId ?? tabs[0].id
  const record = { sessionID, groupId: gid, mainTabId }
  state.storage.tabGroups = [record]
  ;(tg as any).records = null
  return { record, group, tabs }
}

beforeEach(async () => {
  await settle(2)
  state.reset()
  ;(tg as any).records = null
  ;(tg as any).queue = Promise.resolve()
})

test("ensure: cria aba reserva em segundo plano, grupo e persiste", async () => {
  const session = "s-ensure-1"
  const record = await tg.ensure(session, "Trabalho")
  assert.equal(record.sessionID, session)
  assert.equal(state.calls.tabsCreate.length, 1)
  assert.equal(state.calls.tabsCreate[0].url, "about:blank")
  assert.equal(state.calls.tabsCreate[0].active, false)
  assert.equal(state.calls.tabsCreate[0].windowId, 1)
  const group = state.groups.get(record.groupId)!
  assert.equal(group.title, "pi · Trabalho")
  assert.equal(group.collapsed, false)
  assert.equal(group.color, "blue")
  assert.deepEqual(state.storage.tabGroups, [record])
  const tab = state.tabs.get(record.mainTabId)!
  assert.equal(tab.groupId, record.groupId)
})

test("ensure: windowId explícito não consulta getLastFocused; nome vazio usa título base", async () => {
  const session = "s-ensure-2"
  state.addTab({ id: 5, windowId: 5, url: "https://w5" })
  const record = await tg.ensure(session, "   ", 5)
  assert.equal(state.calls.windowsGetLastFocused, 0)
  assert.equal(state.calls.tabsCreate[0].windowId, 5)
  assert.equal(state.groups.get(record.groupId)!.title, "pi")
})

test("ensure: getLastFocused falha e usa windowId undefined", async () => {
  state.impl.windowsGetLastFocused = async () => {
    throw new Error("no window")
  }
  const record = await tg.ensure("s-ensure-3")
  assert.equal(state.calls.tabsCreate[0].windowId, undefined)
  assert.equal(state.groups.get(record.groupId)!.title, "pi")
  assert.ok(record.groupId > 0)
})

test("ensure: reutiliza registro existente e corrige mainTabId ausente", async () => {
  const session = "s-ensure-existing"
  const t1 = tabId()
  const t2 = tabId()
  const { record } = await seed(session, {
    mainTabId: 999999,
    tabs: [
      { id: t1, url: "https://a.test" },
      { id: t2, url: "https://b.test" },
    ],
  })
  const again = await tg.ensure(session)
  assert.equal(again.groupId, record.groupId)
  assert.equal(again.mainTabId, t1)
  assert.equal((state.storage.tabGroups as any[])[0].mainTabId, t1)
})

test("ensure: registro existente com grupo vazio ou removido é recriado", async () => {
  const session = "s-ensure-empty"
  const old = await seed(session, { tabs: [{ id: tabId(), url: "https://x.test" }] })
  // remove a única aba do grupo
  for (const [id, tab] of [...state.tabs.entries()]) {
    if (tab.groupId === old.record.groupId) state.tabs.delete(id)
  }
  const created = await tg.ensure(session)
  assert.notEqual(created.groupId, old.record.groupId)
  assert.equal(state.calls.tabsCreate.length, 1)

  const session2 = "s-ensure-gone"
  const old2 = await seed(session2)
  state.groups.delete(old2.record.groupId)
  const created2 = await tg.ensure(session2)
  assert.notEqual(created2.groupId, old2.record.groupId)
})

test("ensure: aba criada sem id falha e falha ao agrupar remove aba órfã", async () => {
  state.impl.tabsCreate = async () => ({})
  await assert.rejects(() => tg.ensure("s-no-id"), /Could not create the group tab/)

  state.reset()
  ;(tg as any).records = null
  state.impl.tabsGroup = async () => {
    throw new Error("cannot group")
  }
  const before = state.tabs.size
  await assert.rejects(() => tg.ensure("s-group-fail"), /cannot group/)
  assert.equal(state.tabs.size, before)
  assert.equal(state.calls.tabsRemove.length, 1)
})

test("load filtra registros inválidos persistidos", async () => {
  state.storage.tabGroups = [
    null,
    { sessionID: "ok", groupId: 1, mainTabId: 2 },
    { sessionID: 123, groupId: 1, mainTabId: 2 },
    { sessionID: "bad2", groupId: "x", mainTabId: 2 },
    { sessionID: "bad3", groupId: 1, mainTabId: "y" },
  ]
  state.addGroup({ id: 1 })
  state.addTab({ id: 2, groupId: 1 })
  const snap = await tg.snapshot("ok")
  assert.equal(snap.groupId, 1)
  assert.equal(await tg.get("bad2"), null)
})

test("snapshot e list: sem registro, grupo morto, fallback de título/url e mainTabId", async () => {
  assert.deepEqual(await tg.snapshot("missing"), { groupId: null, tabs: [], mainTabId: null })
  assert.equal(await tg.get("missing"), null)
  assert.deepEqual(await tg.list("missing"), [])

  const s = "s-snap"
  const t1 = tabId()
  const t2 = tabId()
  await seed(s, {
    mainTabId: t1,
    tabs: [
      { id: t1, url: "https://a.test", title: "A", active: true },
      { id: t2, url: undefined, pendingUrl: "https://pending.test", title: undefined },
    ],
  })
  const snap = await tg.snapshot(s)
  assert.equal(snap.groupId, state.storage.tabGroups && (state.storage.tabGroups as any[])[0].groupId)
  assert.equal(snap.mainTabId, t1)
  assert.deepEqual(snap.tabs, [
    { id: t1, title: "A", url: "https://a.test", active: true },
    { id: t2, title: "", url: "https://pending.test", active: false },
  ])
  assert.equal((await tg.list(s)).length, 2)

  // mainTabId não está mais no grupo -> usa primeira aba
  ;(tg as any).records[0].mainTabId = 123456
  const snap2 = await tg.snapshot(s)
  assert.equal(snap2.mainTabId, t1)

  // grupo removido -> snapshot vazio
  state.groups.clear()
  assert.deepEqual(await tg.snapshot(s), { groupId: null, tabs: [], mainTabId: null })
})

test("snapshot: query falha e abas sem id são filtradas", async () => {
  const s = "s-snap-query"
  const { record } = await seed(s, { tabs: [{ id: tabId(), url: "https://a.test" }] })
  state.impl.tabsQuery = async () => {
    throw new Error("query failed")
  }
  assert.deepEqual(await tg.snapshot(s), {
    groupId: record.groupId,
    tabs: [],
    mainTabId: null,
  })
})

test("resolveTab: erros de sessão, grupo ausente/vazio e aba fora do grupo", async () => {
  await assert.rejects(() => tg.resolveTab("missing"), /no attached tab|session has no/i)
  await assert.rejects(() => tg.resolveTab("missing", 77), /77/)

  const s = "s-resolve"
  const tabs = [{ id: tabId(), url: "https://a.test" }]
  const { record } = await seed(s, { tabs })
  assert.deepEqual(await tg.resolveTab(s), { tabId: tabs[0].id, groupId: record.groupId })
  assert.deepEqual(await tg.resolveTab(s, tabs[0].id), { tabId: tabs[0].id, groupId: record.groupId })
  await assert.rejects(() => tg.resolveTab(s, 999999), /999999/)

  state.groups.delete(record.groupId)
  await assert.rejects(() => tg.resolveTab(s), /no attached tab|session has no/i)
  await assert.rejects(() => tg.resolveTab(s, tabs[0].id), /999999|no attached|session/i)
})

test("resolveTab: grupo colapsado é expandido; sem mainTabId usa primeira aba; grupo vazio falha", async () => {
  const s = "s-resolve-2"
  const t1 = tabId()
  const t2 = tabId()
  const { record } = await seed(s, {
    mainTabId: 123,
    collapsed: true,
    tabs: [
      { id: t1, url: "https://a.test" },
      { id: t2, url: "https://b.test" },
    ],
  })
  assert.deepEqual(await tg.resolveTab(s), { tabId: t1, groupId: record.groupId })
  assert.equal(state.groups.get(record.groupId)!.collapsed, false)
  assert.ok(state.calls.tabGroupsUpdate.some((call) => call.props.collapsed === false))

  // grupo vazio
  for (const [id, tab] of [...state.tabs.entries()]) {
    if (tab.groupId === record.groupId) state.tabs.delete(id)
  }
  await assert.rejects(() => tg.resolveTab(s), /no tabs/i)
})

test("addTab: anexa em grupo vivo, makeMain, activate e valida janela", async () => {
  const s = "s-add"
  const t1 = tabId()
  const t2 = tabId()
  const { record } = await seed(s, { tabs: [{ id: t1, windowId: 1, url: "https://a.test" }] })
  state.addTab({ id: t2, windowId: 1, url: "https://b.test" })

  const gid = await tg.addTab(s, t2, { makeMain: true, activate: true })
  assert.equal(gid, record.groupId)
  assert.equal((tg as any).records[0].mainTabId, t2)
  assert.equal(state.tabs.get(t2)!.groupId, record.groupId)

  // outra janela é recusada
  const t3 = tabId()
  state.addTab({ id: t3, windowId: 7, url: "https://c.test" })
  await assert.rejects(() => tg.addTab(s, t3), /window/i)
})

test("addTab: sem registro ou grupo morto cria grupo novo com a aba", async () => {
  const s = "s-add-new"
  const t1 = tabId()
  state.addTab({ id: t1, windowId: 1, url: "https://a.test" })
  const gid = await tg.addTab(s, t1, { activate: true })
  assert.ok(state.groups.has(gid))
  assert.equal(state.tabs.get(t1)!.groupId, gid)

  // grupo do registro morreu: recria
  state.groups.delete(gid)
  const t2 = tabId()
  state.addTab({ id: t2, windowId: 1, url: "https://b.test" })
  const gid2 = await tg.addTab(s, t2)
  assert.notEqual(gid2, gid)
  assert.equal(state.tabs.get(t2)!.groupId, gid2)
})

test("assertAttachable: sem registro/grupo não faz nada; mesma janela ok; outra janela falha", async () => {
  await tg.assertAttachable("none", 1)

  const s = "s-attach-check"
  const t1 = tabId()
  const { record } = await seed(s, { tabs: [{ id: t1, windowId: 1, url: "https://a.test" }] })
  const t2 = tabId()
  state.addTab({ id: t2, windowId: 1, url: "https://b.test" })
  await tg.assertAttachable(s, t2)

  const t3 = tabId()
  state.addTab({ id: t3, windowId: 9, url: "https://c.test" })
  await assert.rejects(() => tg.assertAttachable(s, t3), /window/i)

  state.groups.delete(record.groupId)
  await tg.assertAttachable(s, t3)

  // tab.get falha => retorna sem erro
  state.impl.tabsGet = async () => {
    throw new Error("gone")
  }
  await tg.assertAttachable(s, t3)
})

test("createTab: sem grupo e com navegação + beforeNavigate", async () => {
  const s = "s-create-new"
  const before: number[] = []
  const id = await tg.createTab(s, "https://new.test", false, {
    beforeNavigate: async (tabId) => {
      before.push(tabId)
    },
  })
  assert.equal(before.length, 1)
  assert.equal(before[0], id)
  assert.equal(state.tabs.get(id)!.url, "https://new.test")
  // criou about:blank primeiro e depois navegou
  assert.equal(state.calls.tabsCreate[0].url, "about:blank")
  assert.equal(state.calls.tabsUpdate[0].props.url, "https://new.test")
  assert.ok(state.groups.has(state.tabs.get(id)!.groupId))
  assert.equal((tg as any).records[0].mainTabId, id)

  // sem navegação (about:blank), sem beforeNavigate e ativo
  const id2 = await tg.createTab("s-create-new-2", "about:blank", true)
  assert.equal(state.calls.tabsCreate.at(-1).url, "about:blank")
  assert.equal(state.tabs.get(id2)!.active, false)
  assert.ok(!state.calls.tabsUpdate.some((call) => call.tabId === id2 && call.props.active === true))

  // beforeNavigate rejeita e é ignorado; waitForLoad falha e é ignorado
  const id3 = await tg.createTab("s-create-new-3", "https://n.test", false, {
    beforeNavigate: async () => {
      throw new Error("hook failed")
    },
  })
  assert.equal(state.tabs.get(id3)!.url, "https://n.test")
})

test("createTab: sem grupo com tabs.create sem id e getLastFocused falhando", async () => {
  state.impl.windowsGetLastFocused = async () => {
    throw new Error("no window")
  }
  state.impl.tabsCreate = async () => ({})
  await assert.rejects(() => tg.createTab("s-create-no-id", "about:blank"), /Could not create the tab/)
})

test("createTab: grupo existente reaproveita aba principal em branco", async () => {
  const s = "s-create-blank"
  const main = tabId()
  const { record } = await seed(s, {
    mainTabId: main,
    tabs: [{ id: main, windowId: 1, url: "about:blank" }],
  })
  const before: number[] = []
  const id = await tg.createTab(s, "https://site.test", false, {
    beforeNavigate: async (tabId) => {
      before.push(tabId)
    },
  })
  assert.equal(id, main)
  assert.deepEqual(before, [main])
  assert.equal(state.tabs.get(main)!.url, "https://site.test")
  assert.equal(state.tabs.get(main)!.groupId, record.groupId)
  assert.equal(state.calls.tabsCreate.length, 0)
})

test("createTab: reaproveita main na mesma base (mesmo origin) e expande grupo colapsado", async () => {
  const s = "s-create-samebase"
  const main = tabId()
  const { record } = await seed(s, {
    mainTabId: main,
    collapsed: true,
    tabs: [{ id: main, windowId: 1, url: "https://app.test/old", active: true }],
  })
  const id = await tg.createTab(s, "https://app.test/new", true)
  assert.equal(id, main)
  assert.equal(state.tabs.get(main)!.url, "https://app.test/new")
  assert.equal(state.tabs.get(main)!.active, true)
  assert.equal(state.groups.get(record.groupId)!.collapsed, false)
})

test("createTab: main em outra base cria aba nova no grupo; corrige mainTabId obsoleto", async () => {
  const s = "s-create-newtab"
  const main = tabId()
  const { record } = await seed(s, {
    mainTabId: 999999,
    tabs: [{ id: main, windowId: 1, url: "https://old.test" }],
  })
  const id = await tg.createTab(s, "https://other.test/page", false, {
    beforeNavigate: async () => undefined,
  })
  assert.notEqual(id, main)
  const created = state.tabs.get(id)!
  assert.equal(created.groupId, record.groupId)
  assert.equal(created.windowId, 1)
  assert.equal(created.url, "https://other.test/page")
  assert.equal((tg as any).records[0].mainTabId, id)
  assert.equal(state.storage.tabGroups && (state.storage.tabGroups as any[])[0].mainTabId, id)

  // tabs.get da main falha -> source undefined -> windowId undefined
  const s2 = "s-create-newtab-2"
  const main2 = tabId()
  await seed(s2, { mainTabId: main2, tabs: [{ id: main2, windowId: 3, url: "https://aaa.test" }] })
  state.impl.tabsGet = async () => {
    throw new Error("missing main")
  }
  const id2 = await tg.createTab(s2, "https://bbb.test", false)
  assert.equal(state.tabs.get(id2)!.windowId, 1)
})

test("createTab: registro com grupo morto é recriado do zero", async () => {
  const s = "s-create-dead"
  const { record } = await seed(s, { tabs: [{ id: tabId(), url: "https://a.test" }] })
  state.groups.delete(record.groupId)
  const id = await tg.createTab(s, "https://new.test", false)
  assert.ok(state.groups.has(state.tabs.get(id)!.groupId))
  assert.notEqual(state.tabs.get(id)!.groupId, record.groupId)
})

test("setLabel: atualiza título, ignora sessão inexistente e erros", async () => {
  await tg.setLabel("missing", "x")
  const s = "s-label"
  const { record } = await seed(s)
  await tg.setLabel(s, "Meu Projeto")
  assert.equal(state.groups.get(record.groupId)!.title, "pi · Meu Projeto")
  await tg.setLabel(s, undefined)
  assert.equal(state.groups.get(record.groupId)!.title, "pi")

  state.impl.tabGroupsGet = async () => ({ id: record.groupId })
  const originalUpdate = chrome.tabGroups.update
  ;(chrome.tabGroups as any).update = async () => {
    throw new Error("update failed")
  }
  try {
    await tg.setLabel(s, "x")
  } finally {
    ;(chrome.tabGroups as any).update = originalUpdate
  }
})

test("sessionOfGroup e sessionOfTab", async () => {
  const s = "s-session"
  const t1 = tabId()
  const { record } = await seed(s, { tabs: [{ id: t1, url: "https://a.test" }] })
  assert.equal(await tg.sessionOfGroup(record.groupId), s)
  assert.equal(await tg.sessionOfGroup(99999), null)
  assert.equal(await tg.sessionOfTab(t1), s)
  assert.equal(await tg.sessionOfTab(99999), null)

  const t2 = tabId()
  state.addTab({ id: t2, groupId: -1, url: "https://b.test" })
  assert.equal(await tg.sessionOfTab(t2), null)
  const t3 = tabId()
  state.addTab({ id: t3, url: "https://c.test" })
  await assert.rejects(() => chrome.tabGroups.get(777), /No group/)
  await chrome.tabs.update(t3, { groupId: 777 })
  assert.equal(await tg.sessionOfTab(t3), null)
  state.groups.delete(record.groupId)
  assert.equal(await tg.sessionOfGroup(record.groupId), null)
})

test("release: sem registro, desagrupa ativas/páginas e fecha brancas inativas", async () => {
  await tg.release("missing")
  const s = "s-release"
  const activeBlank = tabId()
  const inactiveBlank = tabId()
  const openTab = tabId()
  const { record } = await seed(s, {
    tabs: [
      { id: activeBlank, url: "about:blank", active: true },
      { id: inactiveBlank, url: "chrome://newtab", active: false },
      { id: openTab, url: "https://keep.test", active: false },
    ],
  })
  await tg.release(s)
  assert.equal(await tg.get(s), null)
  // ativa em branco foi desagrupada, não fechada
  assert.ok(state.tabs.has(activeBlank))
  assert.equal(state.tabs.get(activeBlank)!.groupId, -1)
  // branca inativa fechada
  assert.ok(!state.tabs.has(inactiveBlank))
  // página real desagrupada
  assert.ok(state.tabs.has(openTab))
  assert.equal(state.tabs.get(openTab)!.groupId, -1)
  assert.ok(state.calls.tabsUngroup.length >= 2)
  assert.ok(state.calls.tabsRemove.some((ids) => ids.includes(inactiveBlank)))

  // tab sem id é ignorada (simula query retornando item sem id)
  const s2 = "s-release-2"
  await seed(s2)
  state.impl.tabsQuery = async () => [{ groupId: 1, url: "about:blank", active: false }]
  await tg.release(s2)
  assert.equal(await tg.get(s2), null)
})

test("closeTab: erros e sucesso", async () => {
  await assert.rejects(() => tg.closeTab("missing", 1), /no attached tab|session has no/i)
  const s = "s-close"
  const t1 = tabId()
  const { record } = await seed(s, { tabs: [{ id: t1, url: "https://a.test" }] })
  await assert.rejects(() => tg.closeTab(s, 999999), /does not belong|not belong/i)
  await tg.closeTab(s, t1)
  assert.ok(!state.tabs.has(t1))
  assert.ok(state.calls.tabsRemove.some((ids) => ids.includes(t1)))

  // grupo morto -> groupOf null
  state.groups.delete(record.groupId)
  await assert.rejects(() => tg.closeTab(s, 1), /no attached tab|session has no/i)
})

test("cleanup: remove grupos gerenciados desconhecidos e preserva não gerenciados", async () => {
  // grupos gerenciados hospedeiros
  const managedKnown = state.addGroup({ id: 301, title: "pi", collapsed: false })
  const managedBlanks = state.addGroup({ id: 302, title: "pi · outro" })
  const managedKeep = state.addGroup({ id: 303, title: "pi · keep" })
  const unmanaged = state.addGroup({ id: 304, title: "Outro" })
  // registro conhecido
  state.addTab({ id: 400, groupId: managedKnown.id, url: "about:blank" })
  state.storage.tabGroups = [
    { sessionID: "known", groupId: managedKnown.id, mainTabId: 400 },
  ]
  // só brancas: uma ativa e uma inativa
  state.addTab({ id: 401, groupId: managedBlanks.id, url: "about:blank", active: true })
  state.addTab({ id: 402, groupId: managedBlanks.id, url: "chrome://newtab", active: false })
  // keep: uma página real e uma branca
  state.addTab({ id: 403, groupId: managedKeep.id, url: "https://page.test", active: true })
  state.addTab({ id: 404, groupId: managedKeep.id, url: "about:blank", active: false })
  // unmanaged nunca é tocado
  state.addTab({ id: 405, groupId: unmanaged.id, url: "about:blank", active: false })

  await tg.cleanup()

  // known não foi tocado
  assert.ok(state.tabs.has(400))
  // blanks: ativa desagrupada, inativa fechada
  assert.ok(state.tabs.has(401))
  assert.equal(state.tabs.get(401)!.groupId, -1)
  assert.ok(!state.tabs.has(402))
  // keep: só a página real é desagrupada; a branca permanece
  assert.ok(state.tabs.has(403))
  assert.equal(state.tabs.get(403)!.groupId, -1)
  assert.ok(state.tabs.has(404))
  // unmanaged intacto
  assert.ok(state.tabs.has(405))
  assert.equal(state.tabs.get(405)!.groupId, unmanaged.id)
})

test("cleanup: query de grupos falha e retorna cedo", async () => {
  state.impl.tabGroupsQuery = async () => {
    throw new Error("no tabGroups permission")
  }
  await tg.cleanup()
})

test("listeners: aba principal removida atualiza mainTabId ou remove registro", async () => {
  const s = "s-listener-tab"
  const t1 = tabId()
  const t2 = tabId()
  const { record } = await seed(s, {
    mainTabId: t1,
    tabs: [
      { id: t1, url: "https://a.test" },
      { id: t2, url: "https://b.test" },
    ],
  })
  await tg.snapshot(s)
  state.tabs.delete(t1)
  state.events.tabRemoved.emit(t1, {})
  await waitFor(() => (tg as any).records?.[0]?.mainTabId === t2)
  assert.equal((tg as any).records[0].mainTabId, t2)

  // remover a última aba remove registro
  state.tabs.delete(t2)
  state.events.tabRemoved.emit(t2, {})
  await waitFor(() => !((tg as any).records ?? []).some((r: any) => r.sessionID === s))

  // remover aba que não é main não muda nada
  const s2 = "s-listener-tab-2"
  const a = tabId()
  const b = tabId()
  const seeded = await seed(s2, {
    mainTabId: a,
    tabs: [
      { id: a, url: "https://a.test" },
      { id: b, url: "https://b.test" },
    ],
  })
  await tg.snapshot(s2)
  state.tabs.delete(b)
  state.events.tabRemoved.emit(b, {})
  await settle(3)
  assert.equal((tg as any).records.find((r: any) => r.sessionID === s2).mainTabId, a)
  assert.equal((tg as any).records.find((r: any) => r.sessionID === s2).groupId, seeded.record.groupId)

  // query falha no listener de aba removida
  state.tabs.delete(a)
  state.events.tabRemoved.emit(a, {})
  await waitFor(() => !((tg as any).records ?? []).some((r: any) => r.sessionID === s2))
})

test("listeners: grupo removido descarta registro; grupo desconhecido não salva", async () => {
  const s = "s-listener-group"
  const { record } = await seed(s)
  await tg.snapshot(s)
  state.events.groupRemoved.emit({ id: record.groupId })
  await waitFor(() => !((tg as any).records ?? []).some((r: any) => r.sessionID === s))
  assert.equal(await tg.get(s), null)

  state.reset()
  ;(tg as any).records = null
  await tg.snapshot("vazio")
  state.events.groupRemoved.emit({ id: 12345 })
  await settle(3)
  assert.deepEqual((tg as any).records, [])
})

test("currentTabId: sem registro, main vivo, fallback e query falha", async () => {
  assert.equal(await tg.currentTabId("missing"), null)
  const s = "s-current"
  const t1 = tabId()
  const t2 = tabId()
  const { record } = await seed(s, {
    mainTabId: t1,
    tabs: [
      { id: t1, url: "https://a.test" },
      { id: t2, url: "https://b.test" },
    ],
  })
  assert.equal(await tg.currentTabId(s), t1)

  ;(tg as any).records[0].mainTabId = 12345
  assert.equal(await tg.currentTabId(s), t1)

  state.impl.tabsQuery = async () => {
    throw new Error("query failed")
  }
  assert.equal(await tg.currentTabId(s), null)
  assert.equal(record.groupId > 0, true)
})

test("detachTab: valida vínculo e desagrupa", async () => {
  await assert.rejects(() => tg.detachTab("missing", 1), /no attached tabs/i)
  const s = "s-detach"
  const t1 = tabId()
  const t2 = tabId()
  await seed(s, {
    tabs: [
      { id: t1, url: "https://a.test" },
      { id: t2, url: "https://b.test" },
    ],
  })
  await assert.rejects(() => tg.detachTab(s, 999999), /conversation/i)
  await tg.detachTab(s, t2)
  assert.equal(state.tabs.get(t2)!.groupId, -1)
  assert.ok(state.calls.tabsUngroup.some((ids) => ids.includes(t2)))
})
