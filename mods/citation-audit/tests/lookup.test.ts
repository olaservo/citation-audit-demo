import { expect, test } from 'claude-code/testing'

import { answerLookup, TOOL_SPEC, type LookupRecord } from '../hooks/lookup'

const URL_C1 = 'https://data.gov.ie/dataset/mum01-seasonally-adjusted-monthly-unemployment'
const STAGING = 'https://10.20.0.15/dataset/regional-unemployment'

const AUDIT: LookupRecord = {
  id: 'call-1',
  topic: 'unemployment',
  mode: 'strip',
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
  const answer = answerLookup({ labels: ['zz00-c1', 'c1'] }, [AUDIT])
  expect(answer).toContain("[zz00-c1] unknown label, or no longer in this session's audit history")
  expect(answer).toContain('[c1] unknown label')
})
