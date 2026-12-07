export type AuditMode = 'audit' | 'strip' | 'block'

/** One validation message from an interceptor (SEP-2624). */
export type Finding = {
  interceptor: string
  severity: 'info' | 'warn' | 'error'
  path?: string
  message: string
}

export type CitationRow = {
  /**
   * `originalKey` under the call's prefix, unique across the session. For a
   * citation with an `id` it is the label its references and definition are
   * delivered under, `k3f9-c1` in `[c1][k3f9-c1]`.
   */
  key: string
  /** The citation's `id` as the server sent it, else its `name`, else its index. Findings use these. */
  originalKey: string
  name?: string
  url?: string
  /** `flagged`: a check reported an error and the citation was not removed. */
  status: 'passed' | 'stripped' | 'flagged'
  quote?: 'verified' | 'not found' | 'unverified'
  /** A short name for the citation's license, such as "CC BY 4.0". */
  license?: string
  /** The citation's `license` as the server wrote it, when that is a URL. */
  licenseUrl?: string
  /** The publisher or author to credit. */
  credit?: string
  /** The name of the citation's `publisher`. */
  publisher?: string
  /** The name of the citation's `author`. */
  author?: string
  reasons: string[]
  /** The quoted `text`. */
  text?: string
  description?: string
  /** The JSON Pointer the citation is bound by. */
  pointer?: string
  datePublished?: string
  /** `mcp:annotations.lastModified`: when the cited data last changed. */
  lastModified?: string
  thumbnailUrl?: string
}

/** What `src/audit-cli.ts` prints for one tool call. */
export type AuditReport = {
  mode: AuditMode
  /** The citation prefix of this tool call. */
  prefix?: string
  outcome: 'delivered' | 'blocked'
  /** The tool reported an error: its content is delivered as it is, and nothing was audited. */
  isError?: true
  content?: { type: string; text?: string }[]
  /** `reasons`: the errors of the validators that blocked. */
  error?: { code: number; message: string; reasons: string[] }
  citations: CitationRow[]
  findings: Finding[]
  /** Markers shaped like a citation label with no citation, by the label as delivered. Absent when there are none. */
  uncitedMarkers?: { label: string; literal: boolean }[]
}

/**
 * The session's citation prefix allocator, passed to `src/audit-cli.ts`. The
 * key never reaches the model or the UI.
 */
export type PrefixAllocatorState = {
  /** 32 random bytes as hex. */
  key: string
  /** The counter value the next call reserves. */
  next: number
}

/** A report as the mod keeps it, under the tool call's id. */
export type AuditRecord = Omit<AuditReport, 'content'> & { id: string; topic: string }

declare module 'claude-code' {
  interface PluginState {
    'citation-audit': {
      /** The mode set with /citation-audit; null: the configured one. */
      mode: AuditMode | null
      audits: AuditRecord[]
      /** null until the first statistics call. */
      prefixAllocator: PrefixAllocatorState | null
      /** The id of the audit whose band the person hid. */
      hidden: string | null
    }
  }
}
