import { expect, test } from 'claude-code/testing'
import type { CommandRunInput, McpToolResult, On } from 'claude-code'

import type { AuditRecord, AuditReport } from '../types'

const STRIPPED: AuditReport = {
  mode: 'strip',
  outcome: 'delivered',
  summary: [{ tone: 'ok', text: '1 passed' }, { tone: 'error', text: '1 stripped' }],
  delivered: { content: [{ type: 'text', text: 'The rate was 4.8 percent [c1]. Youth unemployment fell.\n\n[c1]: https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment' }] },
  citations: [
    { key: 'c1', name: 'MUM01 - Seasonally Adjusted Monthly Unemployment', url: 'https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment', status: 'passed', label: 'verified', quote: 'verified', license: 'CC BY 4.0', credit: 'Central Statistics Office', reasons: [] },
    { key: 'c2', name: 'MUM01 - Seasonally Adjusted Monthly Unemployment', url: 'https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment', status: 'stripped', label: 'stripped', quote: 'not found', reasons: ['quoted text does not appear'], reason: 'quoted text does not appear' },
  ],
  findings: [{ interceptor: 'citation-quote-check', severity: 'error', path: '_meta["io.github.olaservo/citations"][1].text', message: 'quoted text does not appear' }],
}

const BLOCKED: AuditReport = {
  mode: 'block',
  outcome: 'blocked',
  summary: [{ tone: 'error', text: 'blocked (-32602)' }],
  error: { code: -32602, message: 'Interceptor validation failed', reasons: ['citation-quote-check: quoted text does not appear'] },
  citations: [{ ...STRIPPED.citations[1]!, status: 'flagged', label: 'flagged' }],
  findings: STRIPPED.findings,
}

const UNCITED: AuditReport = {
  mode: 'audit',
  outcome: 'delivered',
  summary: [{ tone: 'warning', text: 'no citations' }],
  delivered: { content: [{ type: 'text', text: 'Consumer prices rose 2.8 percent.' }] },
  citations: [],
  findings: [{ interceptor: 'citation-binding', severity: 'warn', path: '_meta["io.github.olaservo/citations"]', message: 'result carries no citations, so its claims cannot be traced to a source' }],
}

const ABOVE_PROMPT = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 80, scroll: { offset: 0, bodyRows: 20 }, view: {} }

/** The engine stamps a run's origin and presentation; a test names the rest. */
const command = (args: string) => ({ command: 'citation-audit', args }) as CommandRunInput

/** The portal's result as `$.mcp.call` hands it to the mod. */
const CALLED: McpToolResult = {
  content: [{ type: 'text', text: 'The rate was 4.8 percent [c1]. Youth unemployment fell [c2].' }],
  isError: false,
  _meta: { 'io.github.olaservo/citations': [{ id: 'c1' }, { id: 'c2' }] },
}

/** Stands in for the engine, the portal, and src/interceptors/audit-cli.ts, which prints `report`. */
function session(on: On, report: AuditReport, { exitCode = 0, called = CALLED }: { exitCode?: number; called?: McpToolResult } = {}) {
  const runs: { argv: readonly string[]; cwd?: string; stdin?: string }[] = []
  const calls: Record<string, unknown>[] = []
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'Windows_NT' }))
  on('session.cwd', () => ({ value: '/work/citation-audit-demo' }))
  on('mcp.call', (_, e) => {
    expect(e.server).toBe('portal')
    expect(e.tool).toBe('statistics')
    calls.push(e.args)
    return { value: called }
  })
  on('process.run', (_, e) => {
    runs.push({ argv: e.argv, cwd: e.init?.cwd, stdin: e.init?.stdin })
    return { value: { exitCode, stdout: JSON.stringify(report), stderr: 'boom', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { runs, calls }
}

test('a statistics call is answered with the audited content and a note for the model', async ($, on) => {
  const { runs, calls } = session(on, STRIPPED)
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })

  expect(calls).toEqual([{ topic: 'unemployment' }])
  expect(runs[0]?.argv.slice(-2)).toEqual(['src/interceptors/audit-cli.ts', 'audit'])
  expect(runs[0]?.cwd).toBe('/work/citation-audit-demo')
  expect(JSON.parse(runs[0]?.stdin ?? '{}')).toEqual({ result: { content: CALLED.content, _meta: CALLED._meta } })
  expect(ran.result).toEqual(STRIPPED.delivered!.content)
  expect(ran.context?.[0]).toContain('1 passed, 1 stripped')
  expect(ran.context?.[0]).toContain('- [c2] quoted text does not appear')
})

test('a structured result is audited with the text the portal sent', async ($, on) => {
  const structuredContent = { unit: 'thousand' }
  const { runs } = session(on, STRIPPED, {
    called: { ...CALLED, content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, serverContent: CALLED.content },
  })
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'population' })
  expect(JSON.parse(runs[0]?.stdin ?? '{}')).toEqual({ result: { content: CALLED.content, structuredContent, _meta: CALLED._meta } })
})

test('a result that arrives without `_meta` is refused, not reported as uncited', async ($, on) => {
  const { runs } = session(on, UNCITED, { called: { content: CALLED.content, isError: false } })
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  expect(ran.deny).toContain('passed on no `_meta`')
  expect(runs.length).toBe(0)
})

test("the portal's own error reaches the model", async ($, on) => {
  const { runs } = session(on, STRIPPED, { called: { content: [{ type: 'text', text: 'This portal answers only clients that declare' }], isError: true } })
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  expect(ran.deny).toBe('This portal answers only clients that declare')
  expect(runs.length).toBe(0)
})

test('Escape closes the pane', async ($, on) => {
  session(on, STRIPPED)
  const opened: unknown[] = []
  on('ui.open', (_, e) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })
  await $.command.run(command(''))
  expect(opened).toEqual([{ id: 'citation-audit', title: 'Citation audit', closeOnEscape: true }])
})

test('/citation-audit sets the mode the next call runs in', async ($, on) => {
  const { runs } = session(on, STRIPPED)
  expect((await $.command.run(command('strip'))).text).toBe('Citation audit mode: strip.')
  expect((await $.command.run(command('nope'))).text).toContain('Unknown mode')
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  expect(runs[0]?.argv.at(-1)).toBe('strip')
})

test('a blocked result is refused with the interceptor error', async ($, on) => {
  session(on, BLOCKED)
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  expect(ran.deny).toContain('Interceptor validation failed (-32602)')
  expect(ran.deny).toContain('citation-quote-check: quoted text does not appear')
})

test('a failed audit refuses the call', async ($, on) => {
  session(on, STRIPPED, { exitCode: 1 })
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  expect(ran.deny).toContain('the audit could not run: boom')
})

test('other tools are left alone', async ($, on) => {
  const { runs, calls } = session(on, STRIPPED)
  on('tool.call', () => ({ result: 'untouched' }))
  const ran = await $.tool.call({ tool: 'Read', file_path: 'a.md' })
  expect(ran.result).toBe('untouched')
  expect(calls.length).toBe(0)
  expect(runs.length).toBe(0)
})

test('the tool row lists the citations and links only a passed one', async ($, on) => {
  session(on, STRIPPED)
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: 'call-1' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'citation-audit',
      component: 'ToolUse',
      requestId: 'call-1',
      surface,
      props: { tool_use_id: 'call-1', tool: 'mcp__portal__statistics', input: { topic: 'unemployment' }, isRunning: false, isErrored: false, isInterrupted: false },
    })
    expect((await ui.find({ type: 'Text', text: /^citations/ }))?.text).toContain('citations')
    expect((await ui.find({ type: 'Text', text: /^\d+ stripped$/ }))?.text).toBe('1 stripped')
    expect((await ui.find({ type: 'Link' }))?.props.href).toBe('https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment')
    expect((await ui.find({ type: 'Text', text: /quoted text/ }))?.text).toContain('quoted text does not appear')
    await ui.unmount()
  }
})

test('the band above the prompt shows the last audit until it is hidden', async ($, on) => {
  const { runs } = session(on, STRIPPED)
  const mount = () => $.ui.mount({ plugin: 'citation-audit', component: 'AbovePrompt', surface: 'terminal', props: ABOVE_PROMPT })

  let ui = await mount()
  expect(await ui.find({ type: 'Text', text: /statistics\(unemployment\)/ })).toBeUndefined()
  await ui.unmount()

  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: 'call-1' })
  ui = await mount()
  expect((await ui.find({ type: 'Text', text: /statistics\(unemployment\)/ }))?.text).toContain('statistics(unemployment)')
  expect((await ui.find({ type: 'Text', text: /CC BY 4\.0/ }))?.text).toContain('Central Statistics Office')
  expect((await ui.find({ type: 'Link' }))?.props.label).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^\d+ stripped$/ }))?.text).toBe('1 stripped')
  expect((await ui.find({ type: 'Link' }))?.props.href).toBe('https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment')
  await ui.press({ key: 'open-1' })
  expect(runs.at(-1)?.argv.at(-1)).toBe('https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment')
  await ui.press({ key: 'hide' })
  await ui.unmount()

  ui = await mount()
  expect(await ui.find({ type: 'Text', text: /statistics\(unemployment\)/ })).toBeUndefined()
  await ui.unmount()
})

test('the audits and a hidden band are kept with the conversation', async ($, on) => {
  session(on, STRIPPED)
  const kept: string[] = []
  on('state.set', (_, e, next) => {
    if (e.lasts === 'transcript') kept.push(e.key)
    return next(e)
  })
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: 'call-1' })
  expect(kept).toEqual(['audits'])

  const ui = await $.ui.mount({ plugin: 'citation-audit', component: 'AbovePrompt', surface: 'terminal', props: ABOVE_PROMPT })
  await ui.press({ key: 'hide' })
  await ui.unmount()
  expect(kept).toEqual(['audits', 'hidden'])
})

test('the oldest audits go when the list outgrows a kept value', async ($, on) => {
  const long = { ...STRIPPED, findings: [{ ...STRIPPED.findings[0]!, message: 'x'.repeat(30_000) }] }
  session(on, long)
  let ids: string[] = []
  on('state.set', (_, e, next) => {
    if (e.key === 'audits') ids = (e.value as AuditRecord[]).map(a => a.id)
    return next(e)
  })
  for (const id of ['call-1', 'call-2', 'call-3', 'call-4', 'call-5']) {
    const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: id })
    expect(ran.result).toEqual(STRIPPED.delivered!.content)
  }
  expect(ids).toEqual(['call-3', 'call-4', 'call-5'])
})

test('an answer with no citations is delivered with a warning', async ($, on) => {
  session(on, UNCITED)
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'inflation', tool_use_id: 'call-2' })
  expect(ran.result).toEqual(UNCITED.delivered!.content)
  expect(ran.context?.[0]).toContain('no citations')
  expect(ran.context?.[0]).toContain('- warn: result carries no citations')

  const ui = await $.ui.mount({ plugin: 'citation-audit', component: 'AbovePrompt', surface: 'terminal', props: ABOVE_PROMPT })
  expect((await ui.find({ type: 'Text', text: /^no citations$/ }))?.text).toBe('no citations')
  expect((await ui.find({ type: 'Text', text: /names no dataset/ }))?.text).toContain('cannot be traced')
  await ui.unmount()
})

test('a quote with no copy of its source to check reads as unverified', async ($, on) => {
  const quoted = { ...STRIPPED.citations[0]!, key: 'c5', label: 'unverified' as const, quote: 'unverified' as const }
  session(on, { ...STRIPPED, summary: [{ tone: 'ok', text: '2 passed (1 unverified)' }], citations: [STRIPPED.citations[0]!, quoted], findings: [] })
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: 'call-3' })
  expect(ran.context?.[0]).toContain('2 passed (1 unverified)')
  expect(ran.context?.[0]).toContain('quote unverified')

  const ui = await $.ui.mount({ plugin: 'citation-audit', component: 'AbovePrompt', surface: 'terminal', props: ABOVE_PROMPT })
  expect((await ui.find({ type: 'Text', text: /^\? unverified/ }))?.text).toContain('unverified')
  expect((await ui.find({ type: 'Button', key: 'open-1' }))).toBeDefined()
  await ui.unmount()
})

test('the pane lists the last audit, on every surface', async ($, on) => {
  session(on, STRIPPED)
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'citation-audit',
      component: 'Pane',
      requestId: 'citation-audit',
      surface,
      props: { title: 'Citation audit', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
    })
    expect(await ui.find({ type: 'Text', text: /statistics\(unemployment\)/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /^\d+ stripped$/ }))?.text).toBe('1 stripped')
    expect((await ui.find({ type: 'Text', text: /^quote-check/ }))?.text).toBe('quote-check ')
    await ui.unmount()
  }
})
