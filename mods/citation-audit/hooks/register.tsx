import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AuditMode, AuditRecord, AuditReport, CitationRow, PrefixAllocatorState } from '../types'
import { answerLookup, HISTORY, lookupHint, TOOL_NAME, TOOL_SPEC, withoutUrls } from './lookup'

/** A drawing surface's elements, as `$.ui.resolve` hands them. */
type Els = ReturnType<EngineInterface['ui']['resolve']>

const PANE = 'citation-audit'
/** The name Claude calls the lookup tool by: `mcp__`, this plugin's name, and the registered name. */
const LOOKUP_TOOL = `mcp__citation-audit__${TOOL_NAME}`
const MODES: readonly AuditMode[] = ['audit', 'strip', 'block']
const MARK = { passed: '+', stripped: '-', flagged: '!' } as const
const COLOR = { passed: 'success', stripped: 'error', flagged: 'warning' } as const

const mode = atom({ plugin: 'citation-audit', key: 'mode' } as const, null as AuditMode | null)
const audits = atom({ plugin: 'citation-audit', key: 'audits' } as const, [] as AuditRecord[])
const allocator = atom({ plugin: 'citation-audit', key: 'prefixAllocator' } as const, null as PrefixAllocatorState | null)
const hidden = atom({ plugin: 'citation-audit', key: 'hidden' } as const, null as string | null)

function isMode(value: unknown): value is AuditMode {
  return MODES.includes(value as AuditMode)
}

/** The mode set with /citation-audit, else the configured one. */
async function currentMode($: EngineInterface, configured: AuditMode): Promise<AuditMode> {
  return (await read($, mode)) ?? configured
}

/** Passed every check that ran, with a quote the auditor had no copy of the source to check. */
function isUnverified(c: CitationRow): boolean {
  return c.status === 'passed' && c.quote === 'unverified'
}

/** The word a row starts with: the status, or for a passed citation with a quote, what the quote check found. */
function rowWord(c: CitationRow): string {
  return c.status === 'passed' && (c.quote === 'verified' || c.quote === 'unverified') ? c.quote : c.status
}

/** One part per status present, such as "2 passed (1 unverified)" and "3 flagged". */
function tally(citations: readonly CitationRow[]): { status: CitationRow['status']; text: string }[] {
  const of = (status: CitationRow['status']) => citations.filter(c => c.status === status).length
  const unverified = citations.filter(isUnverified).length
  return [
    { status: 'passed' as const, text: `${of('passed')} passed${unverified ? ` (${unverified} unverified)` : ''}` },
    ...(['stripped', 'flagged'] as const).filter(status => of(status)).map(status => ({ status, text: `${of(status)} ${status}` })),
  ]
}

function counts(citations: readonly CitationRow[]): string {
  return citations.length === 0 ? 'no citations' : tally(citations).map(part => part.text).join(', ')
}

/** Whether the citation has an `id`, so its key is a label in the text. Else it is keyed by its name or index. */
function hasLabel(c: CitationRow): boolean {
  return c.originalKey !== c.name && !/^#\d+$/.test(c.originalKey)
}

/** A citation with no label by its name, else its place in the list, such as "entry #5". */
function unlabelledName(c: CitationRow): string {
  return c.name ?? `entry ${c.originalKey}`
}

/**
 * How the model's note names a citation: as the text references it,
 * `[c1][k3f9-c1]`, the visible label then the delivered one. A stripped one by
 * its key. One with no label is named and marked so, as its key is no label
 * the text has.
 */
function refOf(c: CitationRow): string {
  if (!hasLabel(c)) return `(no label) ${unlabelledName(c)}`
  return c.status === 'stripped' ? c.key : `[${c.originalKey}][${c.key}]`
}

function citationLine(c: CitationRow): string {
  return [refOf(c), hasLabel(c) && c.name, c.url, c.license && `license ${c.license}`, c.credit && `credit ${c.credit}`, c.quote && `quote ${c.quote}`]
    .filter(Boolean)
    .join('  ')
}

/** "audit · 2 passed, 3 flagged", each count in its status colour. */
function summary({ Text }: Els, audit: AuditRecord) {
  const prefix = <Text dimColor>{audit.mode} · </Text>
  if (audit.outcome === 'blocked') return [prefix, <Text color="error">blocked ({audit.error?.code})</Text>]
  if (audit.citations.length === 0) return [prefix, <Text color="warning">no citations</Text>]
  return [
    prefix,
    ...tally(audit.citations).flatMap((part, i) => [...(i > 0 ? [<Text dimColor>, </Text>] : []), <Text color={COLOR[part.status]}>{part.text}</Text>]),
  ]
}

/** The cells `summary` takes. */
function summaryWidth(audit: AuditRecord): number {
  return `${audit.mode} · ${audit.outcome === 'blocked' ? `blocked (${audit.error?.code})` : counts(audit.citations)}`.length
}

/** The first reason without the URL or quote it ends in, after a count of them. */
function shortReason(reasons: readonly string[]): string {
  const first = (reasons[0] ?? '')
    .replace(/: (https?:|file:|")[\s\S]*$/, '')
    .replace(/ in https?:\S+$/, ' in the source')
    .replaceAll('`', '')
  return reasons.length > 1 ? `${reasons.length} checks failed: ${first}` : first
}

/**
 * One line per citation, the ones a check failed first. Only a citation that
 * passed every check is drawn with a link, after its license and who to
 * credit. The link has no label. A terminal without hyperlinks draws a
 * labelled link as the label and then the URL, which pushes the rest off the row.
 * An answer with no citations gets one line saying so.
 */
function citationRows({ Box, Button, Link, Text }: Els, citations: readonly CitationRow[], open?: (url: string) => void) {
  if (citations.length === 0) {
    return [
      <Box>
        <Box flexShrink={0}>
          <Text color="warning">{MARK.flagged} {'uncited'.padEnd(11)}</Text>
        </Box>
        <Text dimColor wrap="truncate-end">the answer names no dataset, so its figures cannot be traced to a source</Text>
      </Box>,
    ]
  }
  const failedFirst = [...citations].sort((a, b) => Number(a.status === 'passed') - Number(b.status === 'passed'))
  return failedFirst.map((c, i) => {
    const url = c.status === 'passed' ? c.url : undefined
    const word = rowWord(c)
    // A citation with no id has no label in the text: show its name alone.
    const label = hasLabel(c) ? [`[${c.key}]`, c.name].filter(Boolean).join(' ') : unlabelledName(c)
    return (
      <Box>
        <Box flexShrink={0}>
          <Text color={isUnverified(c) ? undefined : COLOR[c.status]}>
            {isUnverified(c) ? '?' : MARK[c.status]} {word.padEnd(11)}
          </Text>
        </Box>
        {open && url && (
          <Box flexShrink={0} marginRight={1}>
            <Button key={`open-${i}`} label="open" onPress={() => open(url)} />
          </Box>
        )}
        {c.status === 'passed' ? (
          <Text wrap="truncate-end">
            {label}
            <Text dimColor>{[c.license, c.credit].map(part => (part ? ` · ${part}` : '')).join('')}</Text>
            {c.url && <Text dimColor> · </Text>}
            {c.url && <Link href={c.url} />}
          </Text>
        ) : (
          [
            <Box flexShrink={0}>
              <Text>{label}</Text>
            </Box>,
            <Text dimColor wrap="truncate-end">
              {' · '}
              {shortReason(c.reasons)}
            </Text>,
          ]
        )}
      </Box>
    )
  })
}

/**
 * Opens a URL in the person's browser. A row may cut a long URL short, and a
 * terminal that finds links in the text then opens the shortened address.
 */
async function openUrl($: EngineInterface, url: string): Promise<void> {
  const isWindows = (await $.env.get('OS')) === 'Windows_NT'
  // Neither form passes the URL through a shell's parser.
  const argv = isWindows ? ['rundll32', 'url.dll,FileProtocolHandler', url] : ['sh', '-c', 'open "$0" 2>/dev/null || xdg-open "$0"', url]
  const ran = await $.process.run(argv, { timeoutMs: 10_000 })
  if (ran.exitCode !== 0) $.ui.toast(`Could not open ${url}`)
}

/** Where the citations sit in a tool result. Matches CITATIONS_PATH in src/types.ts. */
const CITATIONS_PATH = '_meta["io.github.olaservo/citations"]'

/** A citation prefix key: 32 random bytes as hex, from the hook environment's Web Crypto. */
function newPrefixKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Reserves this call's counter value, and makes the session's key on the
 * first call. `update` writes with compare-and-set and tries again on a miss,
 * so calls that overlap get different values under the same key.
 */
async function reservePrefix($: EngineInterface): Promise<{ prefixKey: string; prefixIndex: number }> {
  const reserved = await update($, allocator, state => ({ key: state?.key ?? newPrefixKey(), next: (state?.next ?? 0) + 1 }))
  return { prefixKey: reserved!.key, prefixIndex: reserved!.next - 1 }
}

/**
 * Runs the host in src/audit-cli.ts: it calls the tool itself, as a client
 * that declares citations, and runs the interceptors over the result. Claude
 * Code's own MCP client hands a mod the result's `content` and not its `_meta`.
 */
async function runAudit($: EngineInterface, dir: string, current: AuditMode, args: Record<string, unknown>): Promise<AuditReport> {
  // Each run is a fresh host, so it is handed the session's key and the counter value reserved for this call.
  const reserved = await reservePrefix($)
  const ran = await $.process.run(['node', '--import', 'tsx', 'src/audit-cli.ts', current], {
    cwd: dir,
    stdin: JSON.stringify({ name: 'statistics', arguments: args, ...reserved }),
    timeoutMs: 60_000,
  })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim().split('\n').pop() || `audit-cli exited ${ran.exitCode}`)
  return JSON.parse(ran.stdout) as AuditReport
}

/** What the model reads after the result: Claude Code passes it no citations. */
function contextFor(report: AuditReport): string {
  const by = (status: CitationRow['status']) => report.citations.filter(c => c.status === status)
  // As in citation_details: a stripped citation's URLs stay out of what the model reads.
  const withReasons = (c: CitationRow) => `- ${refOf(c)} ${(c.status === 'stripped' ? c.reasons.map(withoutUrls) : c.reasons).join('; ')}`
  // A marker with no entry is a finding on `content`, not on a citation.
  const other = report.findings.filter(f => f.severity !== 'info' && !f.path?.startsWith(`${CITATIONS_PATH}[`))
  const delivered = report.citations.find(c => hasLabel(c) && c.status !== 'stripped')
  // The lookup takes a row's key, so the example is a label: a delivered one when there is one.
  const example = delivered ?? report.citations.find(hasLabel)
  return [
    `Citation audit (mode ${report.mode}): ${counts(report.citations)}.`,
    ...(delivered
      ? [`When you use a figure, keep its link and link definition exactly as given, such as ${refOf(delivered)} and [${delivered.key}]: <url>, so the host can tie the claim to its source.`]
      : []),
    ...(example ? [lookupHint(LOOKUP_TOOL, example.key, example === delivered ? example.originalKey : undefined)] : []),
    ...(by('passed').length ? ['Citations that passed every check:', ...by('passed').map(c => `- ${citationLine(c)}`)] : []),
    ...(by('stripped').length
      ? ['Removed from the result because a check failed. Those claims are now uncited, so do not present them as sourced:', ...by('stripped').map(withReasons)]
      : []),
    ...(by('flagged').length ? ['Delivered, but a check failed. Say so if you rely on them:', ...by('flagged').map(withReasons)] : []),
    ...(other.length ? ['Findings about the text:', ...other.map(f => `- ${f.severity}: ${f.message}`)] : []),
  ].join('\n')
}

export const register: Register = (on, options) => {
  const tool = `mcp__${String(options.server || 'portal')}__statistics`
  const configured: AuditMode = isMode(options.mode) ? options.mode : 'audit'

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'citation-audit',
      description: 'Show the citation audits in a pane, or set the mode',
      argumentHint: '[audit|strip|block]',
    })
    await $.tool.register(TOOL_SPEC)
    $.ui.status(await currentMode($, configured))
    return next(e)
  })

  on('command.run', { command: 'citation-audit' }, async ($, e) => {
    const wanted = e.args.trim()
    if (wanted === '') {
      await $.ui.open({ id: PANE, title: 'Citation audit' })
      return { text: `Citation audit pane opened. Mode: ${await currentMode($, configured)}.` }
    }
    if (!isMode(wanted)) return { text: `Unknown mode "${wanted}". Use audit, strip, or block.` }
    await update($, mode, () => wanted)
    $.ui.status(wanted)
    return { text: `Citation audit mode: ${wanted}.` }
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool !== tool) return next(e)
    // The event holds the tool's arguments beside the engine's own fields.
    const { tool: _tool, tool_use_id: id, agentId: _agent, requestMeta: _meta, ...args } = e as unknown as Record<string, unknown> & { tool_use_id: string }
    const current = await currentMode($, configured)
    const dir = String(options.demoDir || (await $.session.cwd()))

    let report: AuditReport
    try {
      report = await runAudit($, dir, current, args)
    } catch (err) {
      return { deny: `citation-audit: the audit could not run: ${err instanceof Error ? err.message : String(err)}` }
    }

    // A tool error was not audited: the model gets it with no note, and it is not counted or kept.
    if (report.isError) return { result: report.content ?? [] }

    const { content, ...record } = report
    await update($, audits, list => [...list, { ...record, id, topic: String(args.topic ?? '') }].slice(-HISTORY))
    await update($, hidden, () => null)
    $.ui.status(`${current} · ${report.outcome === 'blocked' ? 'blocked' : counts(report.citations)}`)

    if (report.outcome === 'blocked' || !content) {
      const { code, message, reasons } = report.error ?? { code: 0, message: 'Blocked', reasons: [] }
      return { deny: [`${message} (${code}). The result was not delivered.`, ...reasons].join('\n') }
    }
    return { result: content, context: [contextFor(report)] }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'citation-audit: its hook failed.' }))

  // Answered from the stored audits, ahead of the permission check: the lookup reads only the mod's own state.
  on('tool.call', { tool: LOOKUP_TOOL }, async ($, e) => {
    const { tool: _tool, tool_use_id: _id, agentId: _agent, requestMeta: _meta, ...args } = e as unknown as Record<string, unknown>
    return { result: answerLookup(args, await read($, audits)) }
  }).catch(() => ({ result: 'citation-audit: the citation lookup failed.' }))

  // The audited citations, under the tool call's own row.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const row = await next(e)
    const audit = (await read($, audits)).find(a => a.id === e.requestId)
    if (!audit) return row
    const els = $.ui.resolve(e)
    const { Box, Text } = els

    return (
      <Box flexDirection="column">
        {row}
        <Box flexDirection="column" marginLeft={2}>
          <Text wrap="truncate-end">
            <Text dimColor>citations · </Text>
            {summary(els, audit)}
          </Text>
          {citationRows(els, audit.citations)}
        </Box>
      </Box>
    )
  })

  // The transcript folds finished calls into one count line. Unfold a group
  // that holds a statistics call, so its row and citations stay on screen.
  on('ui.render', { component: 'ToolGroup' }, ($, e, next) =>
    e.props.calls.some(c => c.tool === tool) ? next({ ...e, props: { ...e.props, isExpanded: true } }) : next(e),
  )

  // The last audit, above the prompt until the person hides it.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const last = (await read($, audits)).at(-1)
    if (e.props.hasSurvey || !last || (await read($, hidden)) === last.id) return next(e)
    const els = $.ui.resolve(e)
    const { Box, Button, Text } = els
    const buttons = (
      <Box flexShrink={0} marginLeft={1}>
        <Button key="details" label="Details" onPress={() => $.ui.open({ id: PANE, title: 'Citation audit' })} />
        <Button key="hide" label="Hide" onPress={() => update($, hidden, () => last.id)} />
      </Box>
    )
    // The band may be three rows tall, so the buttons share the first row
    // where it has room for them. The two buttons take 20 cells.
    const head = `Citations statistics(${last.topic}) · `
    const isWide = e.props.bodyColumns >= head.length + summaryWidth(last) + 20

    return (
      <Box flexDirection="column">
        <Box>
          <Text wrap="truncate-end">
            <Text bold>Citations </Text>
            <Text dimColor>statistics({last.topic}) · </Text>
            {summary(els, last)}
          </Text>
          {isWide && buttons}
        </Box>
        {citationRows(els, last.citations, url => openUrl($, url))}
        {!isWide && buttons}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Button, Text } = els
    const current = await currentMode($, configured)
    const list = await read($, audits)
    const last = list.at(-1)

    return (
      <Box flexDirection="column">
        <Box>
          {MODES.map((m, i) => (
            <Button key={`mode-${m}`} label={m} hotkey={String(i + 1)} variant={m === current ? 'primary' : 'secondary'} onPress={() => update($, mode, () => m)} />
          ))}
        </Box>
        {!last && <Text dimColor>No audits yet. Ask for statistics on population, unemployment, or inflation.</Text>}
        {last && (
          <Box flexDirection="column">
            <Text wrap="truncate-end">
              <Text bold>statistics({last.topic}) </Text>
              {summary(els, last)}
            </Text>
            {citationRows(els, last.citations, url => openUrl($, url))}
            <Text dimColor>{last.findings.length ? 'Findings' : 'No findings.'}</Text>
            {last.findings.map(f => (
              <Box>
                <Box flexShrink={0}>
                  <Text color={f.severity === 'error' ? 'error' : f.severity === 'warn' ? 'warning' : undefined}>{f.severity.padEnd(6)}</Text>
                  <Text>{f.interceptor.replace('citation-', '')} </Text>
                </Box>
                <Text dimColor wrap="truncate-end">
                  {f.path ?? ''} · {f.message}
                </Text>
              </Box>
            ))}
            <Text dimColor>{list.length} audited calls this session.</Text>
          </Box>
        )}
      </Box>
    )
  })
}
