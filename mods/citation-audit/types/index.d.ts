export type AuditMode = 'audit' | 'strip' | 'block'

/** One validation message from an interceptor (SEP-2624). */
export type Finding = {
  interceptor: string
  severity: 'info' | 'warn' | 'error'
  path?: string
  message: string
}

export type CitationRow = {
  /** The citation's `id`, else its `name`, else its index. */
  key: string
  name?: string
  url?: string
  /** `flagged`: a check reported an error and the citation was not removed. */
  status: 'passed' | 'stripped' | 'flagged'
  /** The word a row starts with: the status, or for a passed citation with a quote, what the quote check found. */
  label: 'passed' | 'verified' | 'unverified' | 'stripped' | 'flagged'
  quote?: 'verified' | 'not found' | 'unverified'
  /** A short name for the citation's license, such as "CC BY 4.0". */
  license?: string
  /** The publisher or author to credit. */
  credit?: string
  reasons: string[]
  /** The first reason without the URL or quote it ends in, after a count when there are several. */
  reason?: string
}

/** What `src/interceptors/audit-cli.ts` prints for one tool call. */
export type AuditReport = {
  mode: AuditMode
  outcome: 'delivered' | 'blocked'
  /** The counts, such as "2 passed (1 unverified)" and "3 stripped", or "blocked (-32602)". */
  summary: { tone: 'ok' | 'error' | 'warning'; text: string }[]
  /** The result to deliver. Absent when blocked. */
  delivered?: { content?: { type: string; text?: string }[]; structuredContent?: unknown; _meta?: Record<string, unknown> }
  /** `reasons`: the errors of the validators that blocked. */
  error?: { code: number; message: string; reasons: string[] }
  citations: CitationRow[]
  findings: Finding[]
}

/** A report as the mod keeps it, under the tool call's id. */
export type AuditRecord = Omit<AuditReport, 'delivered'> & { id: string; topic: string }

declare module 'claude-code' {
  interface PluginState {
    'citation-audit': {
      /** The mode set with /citation-audit; null: the configured one. */
      mode: AuditMode | null
      audits: AuditRecord[]
      /** The id of the audit whose band the person hid. */
      hidden: string | null
    }
  }
}
