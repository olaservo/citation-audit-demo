import { expect, test } from 'claude-code/testing'

import { answerLookup, TOOL_SPEC, type LookupRecord } from '../hooks/lookup'

const URL_C1 = 'https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment'
const STAGING = 'https://10.20.0.15/dataset/regional-unemployment'

const AUDIT: LookupRecord = {
  id: 'call-1',
  topic: 'unemployment',
  mode: 'strip',
  prefix: 'k3f9',
  outcome: 'delivered',
  citations: [
    { key: 'k3f9-c1', originalKey: 'c1', name: 'MUM01 - Seasonally Adjusted Monthly Unemployment', url: URL_C1, status: 'passed', quote: 'verified', license: 'CC BY 4.0', credit: 'Central Statistics Office', reasons: [] },
    { key: 'k3f9-c4', originalKey: 'c4', name: 'Northmark Regional Unemployment (staging)', url: STAGING, status: 'stripped', reasons: [`private, loopback, or link-local address: ${STAGING}`], thumbnailUrl: 'file:///srv/ckan/storage/regional-chart.png' },
  ],
}

test('the tool is registered under its short name with a batch of labels', async () => {
  expect(TOOL_SPEC.name).toBe('citation_details')
  expect(TOOL_SPEC.inputSchema.required).toEqual(['labels'])
})

test('a passed citation gets its URL and attribution, a stripped one neither', async () => {
  const answer = answerLookup({ labels: ['k3f9-c1', 'k3f9-c4'] }, [AUDIT])
  expect(answer).toContain(`url: ${URL_C1}`)
  expect(answer).toContain('attribution: "Source: MUM01 - Seasonally Adjusted Monthly Unemployment, Central Statistics Office, licensed CC BY 4.0"')
  expect(answer).toContain('url: withheld, because the citation was stripped')
  expect(answer).toContain('thumbnail: withheld, because the citation was stripped')
  expect(answer.includes('10.20.0.15')).toBe(false)
  expect(answer.includes('file:')).toBe(false)
})

test('a label no stored audit has is answered as unknown', async () => {
  const answer = answerLookup({ labels: ['zz00-c1', 'c9'] }, [AUDIT])
  expect(answer).toContain("[zz00-c1] unknown label, or no longer in this session's audit history")
  expect(answer).toContain('[c9] unknown label')
})

test('a bare label resolves when one tool call has it, and lists the candidates when several do', async () => {
  expect(answerLookup({ labels: ['c1'] }, [AUDIT])).toContain('[c1] resolved to [k3f9-c1]: statistics(unemployment) · strip mode')
  const other = { ...AUDIT, id: 'call-2', topic: 'population', prefix: 'm2x7', citations: [{ ...AUDIT.citations[0]!, key: 'm2x7-c1', name: 'PEA01' }] }
  const answer = answerLookup({ labels: ['c1'] }, [AUDIT, other])
  expect(answer).toContain('  - k3f9-c1: statistics(unemployment) · strip mode · "MUM01 - Seasonally Adjusted Monthly Unemployment"')
  expect(answer).toContain('  - m2x7-c1: statistics(population) · strip mode · "PEA01"')
})

test('a flagged citation keeps its URL, a stripped one does not', async () => {
  const flagged = { key: 'k3f9-c6', originalKey: 'c6', name: 'Northmark Average Weekly Earnings', url: 'https://data.example.org/dataset/northmark-weekly-earnings', status: 'flagged' as const, reasons: ['license requires attribution and the citation names no `publisher` or `author`: https://creativecommons.org/licenses/by-sa/4.0/'] }
  const answer = answerLookup({ labels: ['k3f9-c6', 'k3f9-c4'] }, [{ ...AUDIT, citations: [...AUDIT.citations, flagged] }])
  expect(answer).toContain('url: https://data.example.org/dataset/northmark-weekly-earnings')
  expect(answer).toContain('or `author`: https://creativecommons.org/licenses/by-sa/4.0/')
  expect(answer).toContain('url: withheld, because the citation was stripped')
  expect(answer.includes('10.20.0.15')).toBe(false)
})

test('a marker with no citation is answered as having none', async () => {
  const answer = answerLookup({ labels: ['k3f9-c3', 'c3'] }, [{ ...AUDIT, uncitedMarkers: [{ label: 'c3', literal: true }] }])
  expect(answer).toContain('status: no citation.')
  expect(answer).toContain('renders as literal text')
  expect(answer.includes('unknown label')).toBe(false)
})

test('an author is named as the author, not the publisher', async () => {
  const map = { key: 'k3f9-c3', originalKey: 'c3', name: 'Population density of Ireland counties (2016)', status: 'passed' as const, credit: 'Austiger', author: 'Austiger', license: 'CC BY-SA 4.0', reasons: [] }
  const answer = answerLookup({ labels: ['k3f9-c3'] }, [{ ...AUDIT, citations: [map] }])
  expect(answer).toContain('  author: "Austiger"')
  expect(answer.includes('publisher:')).toBe(false)
})
