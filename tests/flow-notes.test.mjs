import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient } from '@supabase/supabase-js'
import { createFlowNotesApi, normalizeFlowNote, parseFlowNote, withFlowNote } from '../src/lib/flow-notes.ts'
import { createFlowStore } from '../src/lib/flow-work-store.ts'
import { createFlowHistoryStore } from '../src/lib/flow-history-store.ts'
import { mapFlowSnapshot } from '../src/lib/flow-work.ts'

const id = '10000000-0000-4000-8000-000000000002', dayId = '10000000-0000-4000-8000-000000000001'
const time = '2026-12-09T10:00:00Z', saved = 'Leste om OSPF\nLøste oppgaver'
const change = { segmentId: id, expected: null, notes: saved }
const fixture = (notes = null) => ({
  work_day: { id: dayId, started_at: time, created_at: time, logical_date: '2026-12-09',
    timezone: 'UTC', boundary_at: '2026-12-09T04:00:00Z', cutoff_at: '2026-12-10T04:00:00Z', ended_at: null },
  server_time: time,
  segments: [{ id, work_day_id: dayId, started_at: time, created_at: time, ended_at: null, area_id: null, task_id: null, notes }],
})
const tick = () => new Promise(resolve => setImmediate(resolve))

test('notes use the exact original value, with an explicit null for removal and curated conflict feedback', async () => {
  const requests = []
  let response = { id, notes: saved }, status = 200
  const client = createClient('https://example.supabase.co', 'sb_publishable_test', {
    auth: { persistSession: false },
    global: { fetch: async (url, options) => {
      requests.push({ url: String(url), body: options.body && JSON.parse(options.body) })
      return new Response(JSON.stringify(response), { status })
    } },
  })
  const api = createFlowNotesApi(client)
  await api.save(change)
  assert.match(requests[0].url, /\/rpc\/flow_work_segment_save_notes$/)
  assert.deepEqual(requests[0].body, { p_segment_id: id, p_expected_notes: null, p_notes: saved })
  response = { id, notes: null }
  await api.save({ ...change, expected: saved, notes: null })
  assert.deepEqual(requests[1].body, { p_segment_id: id, p_expected_notes: saved, p_notes: null })
  response = [{ id, notes: saved }]
  assert.equal(await api.read(id), saved)
  status = 409
  response = { code: '40001', message: 'internal diagnostic' }
  await assert.rejects(api.save(change), error => error.reload && /annen fane/.test(error.message) && !error.message.includes('internal'))
  assert.equal(normalizeFlowNote(' \n\r\t '), null)
  assert.equal(normalizeFlowNote(' ' + saved + '\n'), saved)
  assert.equal(parseFlowNote('🐋'.repeat(1000)), '🐋'.repeat(1000))
  assert.throws(() => parseFlowNote('🐋'.repeat(1001)))
  assert.deepEqual(mapFlowSnapshot(fixture(saved)), fixture(saved))
})

test('confirmed note updates survive in-flight timer and history reads without changing other fields', async t => {
  const past = fixture()
  const flowState = { current: past, server_time: time, next_boundary_at: null, next_cutoff_at: null, legacy_active: false }
  let releaseFlow
  const flow = createFlowStore({
    load: () => new Promise(resolve => { releaseFlow = resolve }),
    catalog: async () => ({ areas: [], tasks: [] }),
  }, { timezone: () => 'UTC' })
  t.after(() => flow.disconnect())
  flow.connect()
  flow.applyNote(change)
  releaseFlow(flowState)
  await tick()
  assert.equal(flow.getSnapshot().phase, 'running')
  assert.deepEqual(flow.getSnapshot().data.current, fixture(saved))
  const before = flow.getSnapshot()
  flow.applyNote({ ...change, notes: 'Lagret senere et annet sted' })
  assert.equal(flow.getSnapshot(), before)

  let releaseList
  const history = createFlowHistoryStore({
    list: () => new Promise(resolve => { releaseList = resolve }),
    statistics: async () => ({ total: 0, server_time: time, period: { kind: 'total', anchor: null } }),
  })
  t.after(() => history.disconnect())
  history.connect()
  history.applyNote(change)
  releaseList({ rows: [{ key: 'flow:' + dayId, id: dayId, source: 'flow', started_at: time, snapshot: past }], next_cursor: null, server_time: time })
  await tick()
  assert.deepEqual(history.getSnapshot().rows[0].snapshot, fixture(saved))
  assert.equal(history.getSnapshot().statistics.total, 0)
  assert.deepEqual(withFlowNote(fixture('Nyere notat'), change), fixture('Nyere notat'))
})
