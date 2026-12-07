import { expect, test } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import type { AuditReport } from '../types'

const STRIPPED: AuditReport = {
  mode: 'strip',
  prefix: 'k3f9',
  outcome: 'delivered',
  content: [{ type: 'text', text: 'The rate was 4.8 percent [c1][k3f9-c1]. Youth unemployment fell. It will fall further [c3].\n\n[k3f9-c1]: https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment' }],
  citations: [
    {
      key: 'k3f9-c1',
      originalKey: 'c1',
      name: 'MUM01 - Seasonally Adjusted Monthly Unemployment',
      url: 'https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment',
      status: 'passed',
      quote: 'verified',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      credit: 'Central Statistics Office',
      publisher: 'Central Statistics Office',
      reasons: [],
      text: '"MUM01C02","Seasonally Adjusted Monthly Unemployment Rate","202610","2026 October","316","15 - 74 years","-","Both sexes","%","4.8"',
      lastModified: '2026-11-04',
    },
    { key: 'k3f9-c2', originalKey: 'c2', name: 'MUM01 - Seasonally Adjusted Monthly Unemployment', url: 'https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment', status: 'stripped', quote: 'not found', reasons: ['quoted text does not appear'], text: 'The rate was 9.9 percent.' },
  ],
  findings: [
    { interceptor: 'citation-quote-check', severity: 'error', path: '_meta["io.github.olaservo/citations"][1].text', message: 'quoted text does not appear' },
    { interceptor: 'citation-binding', severity: 'warn', path: 'content', message: 'marker [c3] has no citation and no link definition, so it renders as literal text' },
  ],
  uncitedMarkers: [{ label: 'c3', literal: true }],
}

const BLOCKED: AuditReport = {
  mode: 'block',
  outcome: 'blocked',
  error: { code: -32602, message: 'Interceptor validation failed', reasons: ['citation-quote-check: quoted text does not appear'] },
  citations: [{ ...STRIPPED.citations[1]!, status: 'flagged' }],
  findings: STRIPPED.findings,
}

const UNCITED: AuditReport = {
  mode: 'audit',
  outcome: 'delivered',
  content: [{ type: 'text', text: 'Consumer prices rose 2.8 percent.' }],
  citations: [],
  findings: [{ interceptor: 'citation-binding', severity: 'warn', path: '_meta["io.github.olaservo/citations"]', message: 'result carries no citations, so its claims cannot be traced to a source' }],
}

/** What src/audit-cli.ts prints for a call the server answered with an error. */
const ERRORED: AuditReport = {
  mode: 'audit',
  prefix: 'p2q7',
  outcome: 'delivered',
  isError: true,
  content: [{ type: 'text', text: 'Input validation error: Invalid arguments for tool statistics' }],
  citations: [],
  findings: [],
}

const ABOVE_PROMPT = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 80, scroll: { offset: 0, bodyRows: 20 }, view: {} }

/** The engine stamps a run's origin and presentation; a test names the rest. */
const command = (args: string) => ({ command: 'citation-audit', args }) as CommandRunInput

/** Every value the mod writes to its state, in order. */
const writes: { key: string; value: unknown }[] = []

/** Stands in for the engine and for src/audit-cli.ts, which prints `report`. */
function session(on: On, reports: AuditReport | AuditReport[], exitCode = 0) {
  const runs: { argv: readonly string[]; cwd?: string; stdin?: string; allocator?: unknown }[] = []
  writes.length = 0
  on('state.set', (_, e, next) => {
    writes.push({ key: e.key, value: e.value })
    return next(e)
  })
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'Windows_NT' }))
  on('session.cwd', () => ({ value: '/work/citation-audit-demo' }))
  on('process.run', (_, e) => {
    // The allocator as last written when the audit starts.
    const allocator = writes.findLast(write => write.key === 'prefixAllocator')?.value
    runs.push({ argv: e.argv, cwd: e.init?.cwd, stdin: e.init?.stdin, allocator })
    // One report per audit, in order; the last one repeats.
    const report = Array.isArray(reports) ? reports[Math.min(runs.length, reports.length) - 1] : reports
    return { value: { exitCode, stdout: JSON.stringify(report), stderr: 'boom', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return runs
}

test('a statistics call is answered with the audited content and a note for the model', async ($, on) => {
  const runs = session(on, STRIPPED)
  // The fixture is a strip-mode report, so the call runs in strip mode.
  await $.command.run(command('strip'))
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })

  expect(runs[0]?.argv.slice(-2)).toEqual(['src/audit-cli.ts', 'strip'])
  expect(runs[0]?.cwd).toBe('/work/citation-audit-demo')
  const stdin = JSON.parse(runs[0]?.stdin ?? '{}')
  expect(stdin).toEqual({ name: 'statistics', arguments: { topic: 'unemployment' }, prefixKey: stdin.prefixKey, prefixIndex: 0 })
  expect(stdin.prefixKey).toMatch(/^[0-9a-f]{64}$/)
  expect(ran.result).toEqual(STRIPPED.content)
  expect(ran.context?.[0]).toContain('(mode strip): 1 passed, 1 stripped')
  expect(ran.context?.[0]).toContain('- [c1][k3f9-c1]  MUM01')
  expect(ran.context?.[0]).toContain('When you use a figure, keep its link and link definition exactly as given, such as [c1][k3f9-c1] and [k3f9-c1]: <url>,')
  expect(String(ran.context?.[0]).includes('tool call')).toBe(false)
  expect(ran.context?.[0]).toContain('- k3f9-c2 quoted text does not appear')
  expect(ran.context?.[0]).toContain('- warn: marker [c3] has no citation and no link definition')
  expect(ran.context?.[0]).toContain(`Call mcp__citation-audit__citation_details with labels such as "k3f9-c1", the label in the link's reference part (k3f9-c1 in [c1][k3f9-c1]), not its visible text,`)
})

test('a citation with no id is named in the note and marked as having no label, never by its key', async ($, on) => {
  const pea01 = 'PEA01 - Population Estimates (Persons in April)'
  const named = { key: `k3f9-${pea01}`, originalKey: pea01, name: pea01, url: 'https://data.gov.ie/dataset/pea01-population-estimates-persons-in-april', status: 'passed' as const, license: 'CC BY 4.0', reasons: [] }
  const empty = { key: 'k3f9-#5', originalKey: '#5', status: 'stripped' as const, reasons: ['citation has none of `id`, `name`, or `url`'] }
  session(on, { ...STRIPPED, citations: [STRIPPED.citations[0]!, named, empty], findings: [] })
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'population', tool_use_id: 'call-1' })
  const note = String(ran.context?.[0])
  expect(note).toContain(`- (no label) ${pea01}  https://data.gov.ie/dataset/pea01-population-estimates-persons-in-april  license CC BY 4.0`)
  expect(note).toContain('- (no label) entry #5 citation has none of `id`, `name`, or `url`')
  expect(note).toContain('labels such as "k3f9-c1"')
  expect(note.includes(`k3f9-${pea01}`)).toBe(false)
  expect(note.includes('k3f9-#5')).toBe(false)

  // The lookup still finds the row by its key.
  const lookup = await $.tool.call({ tool: 'mcp__citation-audit__citation_details', labels: [`k3f9-${pea01}`] })
  expect(String(lookup.result)).toContain(`name: "${pea01}"`)

  // The rows show the name alone, as the note does.
  const ui = await $.ui.mount({ plugin: 'citation-audit', component: 'AbovePrompt', surface: 'terminal', props: ABOVE_PROMPT })
  expect((await ui.find({ type: 'Text', text: /^entry #5$/ }))?.text).toBe('entry #5')
  expect(await ui.find({ type: 'Text', text: /k3f9-#5|k3f9-PEA01/ })).toBeUndefined()
  await ui.unmount()
})

test('a result whose citations have no label gets no lookup example', async ($, on) => {
  const pea01 = 'PEA01 - Population Estimates (Persons in April)'
  session(on, { ...STRIPPED, citations: [{ key: `k3f9-${pea01}`, originalKey: pea01, name: pea01, status: 'passed', reasons: [] }], findings: [] })
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'population' })
  expect(String(ran.context?.[0]).includes('citation_details')).toBe(false)
  expect(ran.context?.[0]).toContain(`- (no label) ${pea01}`)
})

test("the note withholds a stripped citation's URLs, as citation_details does, and keeps a flagged one's", async ($, on) => {
  const staging = 'https://10.20.0.15/dataset/regional-unemployment'
  const license = 'https://creativecommons.org/licenses/by-sa/4.0/'
  session(on, {
    ...STRIPPED,
    citations: [
      STRIPPED.citations[0]!,
      {
        key: 'k3f9-c4',
        originalKey: 'c4',
        name: 'Northmark Regional Unemployment (staging)',
        url: staging,
        status: 'stripped',
        reasons: [`private, loopback, or link-local address: ${staging}`, 'scheme "file" is not in the allow-list (https): file:///srv/ckan/storage/regional-chart.png'],
        thumbnailUrl: 'file:///srv/ckan/storage/regional-chart.png',
      },
      { key: 'k3f9-c6', originalKey: 'c6', name: 'Northmark Average Weekly Earnings', status: 'flagged', reasons: [`license requires attribution and the citation names no \`publisher\` or \`author\`: ${license}`] },
    ],
  })
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  const note = String(ran.context?.[0])
  expect(note).toContain('- k3f9-c4 private, loopback, or link-local address: [URL withheld]; scheme "file" is not in the allow-list (https): [URL withheld]')
  expect(note.includes('10.20.0.15')).toBe(false)
  expect(note.includes('file:')).toBe(false)
  expect(note).toContain(`- [c6][k3f9-c6] license requires attribution and the citation names no \`publisher\` or \`author\`: ${license}`)
})

test('citation_details answers from the stored audit, and gives no URL for a stripped citation', async ($, on) => {
  const runs = session(on, STRIPPED)
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: 'call-1' })
  const ran = await $.tool.call({ tool: 'mcp__citation-audit__citation_details', labels: ['k3f9-c1', 'k3f9-c2', 'zz00-c1', 'c1'] })
  const answer = String(ran.result)
  expect(answer.includes(JSON.parse(runs[0]?.stdin ?? '{}').prefixKey)).toBe(false)
  expect(answer).toContain('[k3f9-c1] statistics(unemployment) · strip mode\n')
  expect(answer).toContain('url: https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment')
  expect(answer).toContain('data last modified: "2026-11-04"')
  expect(answer).toContain('  publisher: "Central Statistics Office"\n')
  expect(answer).toContain('attribution: "Source: MUM01 - Seasonally Adjusted Monthly Unemployment, Central Statistics Office, licensed CC BY 4.0"')
  expect(answer).toContain('url: withheld, because the citation was stripped')
  expect(answer).toContain('quote (not found in the source): "The rate was 9.9 percent."')
  expect(answer).toContain("[zz00-c1] unknown label, or no longer in this session's audit history: the mod keeps the last 50 audits.")
  // The visible text alone resolves, as one audit has a c1.
  expect(answer).toContain('[c1] resolved to [k3f9-c1]: statistics(unemployment) · strip mode\n')
})

test('citation_details lists the tool calls a bare label could mean, and each namespaced label finds its own', async ($, on) => {
  const population: AuditReport = {
    mode: 'audit',
    prefix: 'm2x7',
    outcome: 'delivered',
    content: [{ type: 'text', text: 'Population 5,525,600 [c1][m2x7-c1].\n\n[m2x7-c1]: https://data.gov.ie/dataset/pea01-population-estimates-persons-in-april' }],
    citations: [{ key: 'm2x7-c1', originalKey: 'c1', name: 'PEA01 - Population Estimates (Persons in April)', url: 'https://data.gov.ie/dataset/pea01-population-estimates-persons-in-april', status: 'passed', reasons: [] }],
    findings: [],
  }
  session(on, [STRIPPED, population])
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: 'call-1' })
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'population', tool_use_id: 'call-2' })
  expect(ran.context?.[0]).toContain('- [c1][m2x7-c1]  PEA01')

  const bare = String((await $.tool.call({ tool: 'mcp__citation-audit__citation_details', labels: ['c1'] })).result)
  expect(bare).toContain(`[c1] is the visible text of 2 labels from different tool calls. Pass the one you mean, from the link's reference part, such as "k3f9-c1" in [c1][k3f9-c1]:`)
  expect(bare).toContain('  - k3f9-c1: statistics(unemployment) · strip mode · "MUM01 - Seasonally Adjusted Monthly Unemployment"')
  expect(bare).toContain('  - m2x7-c1: statistics(population) · audit mode · "PEA01 - Population Estimates (Persons in April)"')
  expect(bare.includes('url:')).toBe(false)

  const full = String((await $.tool.call({ tool: 'mcp__citation-audit__citation_details', labels: ['m2x7-c1'] })).result)
  expect(full).toContain('[m2x7-c1] statistics(population) · audit mode\n')
  expect(full).toContain('url: https://data.gov.ie/dataset/pea01-population-estimates-persons-in-april')
})

test('citation_details says a marker with no citation has none behind it', async ($, on) => {
  session(on, STRIPPED)
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: 'call-1' })
  const ran = await $.tool.call({ tool: 'mcp__citation-audit__citation_details', labels: ['k3f9-c3'] })
  const answer = String(ran.result)
  expect(answer).toContain('[k3f9-c3] statistics(unemployment) · strip mode\n  status: no citation.')
  expect(answer).toContain('renders as literal text. Do not present the claim it marks as sourced')
  expect(answer.includes('unknown label')).toBe(false)
  // The marker is delivered as the server sent it, [c3], so the bare label finds it too.
  const bare = String((await $.tool.call({ tool: 'mcp__citation-audit__citation_details', labels: ['c3'] })).result)
  expect(bare).toContain('[c3] resolved to [k3f9-c3]: statistics(unemployment) · strip mode\n')
  expect(bare).toContain('status: no citation.')
})

test('citation_details before any audit says there is nothing to look up', async ($, on) => {
  session(on, STRIPPED)
  const ran = await $.tool.call({ tool: 'mcp__citation-audit__citation_details', labels: ['c1'] })
  expect(String(ran.result)).toContain('No statistics call has been audited')
})

test('each call reserves the next counter value under the session key before the audit runs', async ($, on) => {
  const runs = session(on, STRIPPED)
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  const [first, second] = runs.map(run => JSON.parse(run.stdin ?? '{}'))
  expect(second.prefixKey).toBe(first.prefixKey)
  expect([first.prefixIndex, second.prefixIndex]).toEqual([0, 1])
  // When each audit started, the counter had already moved past its value.
  expect(runs.map(run => run.allocator)).toEqual([
    { key: first.prefixKey, next: 1 },
    { key: first.prefixKey, next: 2 },
  ])
})

test('overlapping calls get different counter values under one key', async ($, on) => {
  const runs = session(on, STRIPPED)
  await Promise.all([1, 2, 3].map(n => $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: `call-${n}` })))
  const stdins = runs.map(run => JSON.parse(run.stdin ?? '{}'))
  expect(stdins.map(stdin => stdin.prefixIndex).sort()).toEqual([0, 1, 2])
  expect(new Set(stdins.map(stdin => stdin.prefixKey)).size).toBe(1)
})

test('the prefix key reaches only the audit, never the model or the stored audits', async ($, on) => {
  const runs = session(on, STRIPPED)
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment', tool_use_id: 'call-1' })
  const { prefixKey } = JSON.parse(runs[0]?.stdin ?? '{}')
  expect(JSON.stringify([ran.result, ran.context]).includes(prefixKey)).toBe(false)
  const stored = writes.filter(write => write.key !== 'prefixAllocator')
  expect(stored.some(write => write.key === 'audits')).toBe(true)
  expect(JSON.stringify(stored).includes(prefixKey)).toBe(false)
})

test('/citation-audit sets the mode the next call runs in', async ($, on) => {
  const runs = session(on, STRIPPED)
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
  session(on, STRIPPED, 1)
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'unemployment' })
  expect(ran.deny).toContain('the audit could not run: boom')
})

test('other tools are left alone', async ($, on) => {
  const runs = session(on, STRIPPED)
  on('tool.call', () => ({ result: 'untouched' }))
  const ran = await $.tool.call({ tool: 'Read', file_path: 'a.md' })
  expect(ran.result).toBe('untouched')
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
  const runs = session(on, STRIPPED)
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

test('an answer with no citations is delivered with a warning', async ($, on) => {
  const runs = session(on, UNCITED)
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', topic: 'inflation', tool_use_id: 'call-2' })
  // With no /citation-audit, the call runs in the configured mode, audit.
  expect(runs[0]?.argv.at(-1)).toBe('audit')
  expect(ran.result).toEqual(UNCITED.content)
  expect(ran.context?.[0]).toContain('no citations')
  expect(ran.context?.[0]).toContain('- warn: result carries no citations')

  const ui = await $.ui.mount({ plugin: 'citation-audit', component: 'AbovePrompt', surface: 'terminal', props: ABOVE_PROMPT })
  expect((await ui.find({ type: 'Text', text: /^no citations$/ }))?.text).toBe('no citations')
  expect((await ui.find({ type: 'Text', text: /names no dataset/ }))?.text).toContain('cannot be traced')
  await ui.unmount()
})

test('a tool error is passed on with no note, and is not counted or kept', async ($, on) => {
  session(on, ERRORED)
  const ran = await $.tool.call({ tool: 'mcp__portal__statistics', tool_use_id: 'call-err' })
  expect(ran.result).toEqual(ERRORED.content)
  expect(ran.context).toBeUndefined()
  expect(writes.some(write => write.key === 'audits')).toBe(false)

  const band = await $.ui.mount({ plugin: 'citation-audit', component: 'AbovePrompt', surface: 'terminal', props: ABOVE_PROMPT })
  expect(await band.find({ type: 'Text', text: /statistics\(/ })).toBeUndefined()
  await band.unmount()
  const pane = await $.ui.mount({
    plugin: 'citation-audit',
    component: 'Pane',
    requestId: 'citation-audit',
    surface: 'terminal',
    props: { title: 'Citation audit', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect(await pane.find({ type: 'Text', text: /^No audits yet/ })).toBeDefined()
  await pane.unmount()
})

test('a quote with no copy of its source to check reads as unverified', async ($, on) => {
  const quoted = { ...STRIPPED.citations[0]!, key: 'k3f9-c5', originalKey: 'c5', quote: 'unverified' as const }
  session(on, { ...STRIPPED, citations: [STRIPPED.citations[0]!, quoted], findings: [] })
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
