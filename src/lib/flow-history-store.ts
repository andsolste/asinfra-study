import type { createFlowHistoryApi, AttributionEdit, FlowHistoryEntry, HistoryCursor } from './flow-history.ts'
import type { HistoryEdit } from './study-history.ts'
import type { createStatisticsApi, FlowPeriod, FlowStatistics, AreaStatistics } from './flow-statistics.ts'
import { browserTimezone } from './flow-work.ts'
import { NativeCorrectionError } from './flow-history.ts'
import { correctionMatches, deletionMatches } from './native-period.ts'
import type { NativeSegmentCorrection, NativeSegmentDeletion } from './native-period.ts'
import { withFlowNote } from './flow-notes.ts'
import type { FlowNoteChange } from './flow-notes.ts'

type Status = 'loading' | 'ready' | 'error'
type State = {
  rows: FlowHistoryEntry[]; status: Status; listError: string | null; cursor: HistoryCursor | null; loadingMore: boolean
  period: FlowPeriod; timezone: string | null; statistics: FlowStatistics | null; statisticsStatus: Status; statisticsError: string | null
  selectedArea: { id: string | null } | null; area: AreaStatistics | null; areaStatus: Status; areaError: string | null
  mutation: 'saving' | 'deleting' | null; error: string | null; notice: string; correctionBlocked: string | null
}
type Api = ReturnType<typeof createFlowHistoryApi> & ReturnType<typeof createStatisticsApi>
type Lane = 'list' | 'statistics' | 'area' | 'write'
function updateEntryNote(entry: FlowHistoryEntry, change: FlowNoteChange): FlowHistoryEntry {
  if (entry.source !== 'flow') return entry
  const snapshot = withFlowNote(entry.snapshot, change)
  return snapshot === entry.snapshot ? entry : { ...entry, snapshot }
}
// Independent read lanes: changing a chart must never reorder history or let a
// late response replace a newer selection. Writes reconcile all affected views.
export function createFlowHistoryStore(api: Api, timezone: string | null = browserTimezone()) {
  let state: State = { rows: [], status: 'loading', listError: null, cursor: null, loadingMore: false,
    period: { kind: 'week', anchor: null }, timezone, statistics: null, statisticsStatus: 'loading', statisticsError: null,
    selectedArea: null, area: null, areaStatus: 'loading', areaError: null, mutation: null, error: null, notice: '', correctionBlocked: null }
  let connected = false
  let notesDuringList: FlowNoteChange[] = []
  const requests: Record<Lane, AbortController | null> = { list: null, statistics: null, area: null, write: null }
  const listeners = new Set<() => void>()
  let anchor: { server: number; received: number } | null = null
  const update = (values: Partial<State>) => { state = { ...state, ...values }; listeners.forEach(fn => fn()) }
  function cancel(lane: Lane) { requests[lane]?.abort(); requests[lane] = null }
  function start(lane: Lane) { cancel(lane); const controller = new AbortController(); requests[lane] = controller; return controller }
  function syncClock(time: string) { anchor = { server: Date.parse(time), received: performance.now() } }
  async function list(more = false) {
    if (!connected || more && (requests.list || state.status !== 'ready' || !state.cursor || state.mutation)) return
    const controller = start('list'), cursor = more ? state.cursor : null, previous = more ? state.rows : []
    notesDuringList = []
    const timeout = setTimeout(() => controller.abort(), 15000)
    update(more ? { loadingMore: true, listError: null } : { status: 'loading', listError: null, cursor: null, loadingMore: false })
    try {
      const page = await api.list(cursor, controller.signal)
      if (requests.list !== controller) return
      const rows = [...previous, ...page.rows].map(entry => notesDuringList.reduce(updateEntryNote, entry))
      if (new Set(rows.map(r => r.key)).size !== rows.length || previous.length && page.rows.some(r => Date.parse(r.started_at) > Date.parse(previous.at(-1)!.started_at))) throw new Error()
      syncClock(page.server_time); update({ rows, cursor: page.next_cursor, status: 'ready' })
    } catch {
      if (requests.list === controller) update({ status: more ? 'ready' : 'error', listError: 'Kunne ikke hente historikken. Hent på nytt for oppdatert rekkefølge.' })
    } finally { clearTimeout(timeout); if (requests.list === controller) { requests.list = null; update({ loadingMore: false }) } }
  }
  async function statistics() {
    if (!connected) return
    const controller = start('statistics'), period = state.period, zone = state.timezone
    const timeout = setTimeout(() => controller.abort(), 30000)
    update({ statistics: null, statisticsStatus: 'loading', statisticsError: null })
    try {
      const result = await api.statistics(period, zone, controller.signal)
      if (requests.statistics === controller) {
        syncClock(result.server_time)
        update({ statistics: result, period: { kind: result.period.kind, anchor: result.period.anchor }, statisticsStatus: 'ready' })
      }
    } catch (error) {
      if (requests.statistics === controller) update({ statisticsStatus: 'error', statisticsError: error instanceof Error ? error.message : 'Kunne ikke hente statistikken.' })
    } finally { clearTimeout(timeout); if (requests.statistics === controller) requests.statistics = null }
  }
  async function area() {
    if (!connected || !state.selectedArea) return
    const controller = start('area'), id = state.selectedArea.id, zone = state.timezone
    const timeout = setTimeout(() => controller.abort(), 30000)
    update({ area: null, areaStatus: 'loading', areaError: null })
    try {
      const result = await api.area(id, zone, controller.signal)
      if (requests.area === controller) { syncClock(result.total.server_time); update({ area: result, areaStatus: 'ready' }) }
    } catch {
      if (requests.area === controller) update({ areaStatus: 'error', areaError: 'Kunne ikke hente området. Kontroller visningstidssonen og prøv igjen.' })
    } finally { clearTimeout(timeout); if (requests.area === controller) requests.area = null }
  }
  async function refresh() { if (connected && !requests.write) await Promise.all([list(), statistics(), area()]) }
  async function mutate(operation: (signal: AbortSignal) => Promise<unknown>, kind: 'saving' | 'deleting', native?: NativeSegmentCorrection | NativeSegmentDeletion) {
    if (!connected || requests.write || state.mutation || state.status !== 'ready' || requests.list || native && state.correctionBlocked === native.segmentId) return false
    cancel('list'); cancel('statistics'); cancel('area')
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000)
    requests.write = controller
    update({ mutation: kind, error: null, notice: '', statistics: null, statisticsStatus: 'loading', area: null })
    let confirmed = false
    try {
      await operation(controller.signal)
      if (requests.write !== controller) return false
      confirmed = true
      update({ notice: kind === 'saving' ? 'Endringene er lagret.' : native ? 'Arbeidsperioden er slettet.' : 'Den eldre registreringen er slettet.' })
    } catch (error) {
      if (requests.write !== controller) return false
      if (native) {
        // An uncertain write is checked by reading canonical state, NEVER by
        // silently replacing expected values and resending the user's draft.
        if (!(error instanceof NativeCorrectionError) || error.kind === 'unknown') {
          try {
            if (!controller.signal.aborted) {
              const snapshot = await api.nativeSnapshot(native.dayId, controller.signal)
              confirmed = 'desired' in native ? correctionMatches(snapshot, native) : deletionMatches(snapshot, native)
            }
          } catch { /* Fresh review is required if the read is also uncertain. */ }
        }
        if (requests.write !== controller) return false
        if (confirmed) update({ notice: kind === 'deleting' ? 'Slettingen er bekreftet fra oppdatert status.' : 'Korrigeringen er bekreftet fra oppdatert status.' })
        else update({ error: error instanceof NativeCorrectionError ? error.message :
          `${kind === 'deleting' ? 'Slettingen' : 'Korrigeringen'} kunne ikke bekreftes. Hent på nytt og åpne editoren igjen.`,
          correctionBlocked: error instanceof NativeCorrectionError && error.kind === 'validation' ? null : native.segmentId })
      } else update({ error: 'Handlingen kunne ikke bekreftes. Kontroller oppdaterte data før du prøver igjen. Korrigert arbeid må ikke overlappe andre registreringer.' })
    } finally {
      clearTimeout(timeout)
      if (requests.write === controller) { requests.write = null; await refresh(); if (connected) update({ mutation: null }) }
    }
    return confirmed
  }
  return {
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } }, getSnapshot: () => state,
    now: () => anchor ? anchor.server + Math.max(0, performance.now() - anchor.received) : Date.now(),
    connect() { connected = true; update({ mutation: null }); void refresh() },
    disconnect() { connected = false; (Object.keys(requests) as Lane[]).forEach(cancel) },
    refresh, more: () => list(true),
    applyNote(change: FlowNoteChange) {
      if (!connected) return
      if (requests.list) notesDuringList.push(change)
      const rows = state.rows.map(entry => updateEntryNote(entry, change))
      if (rows.some((row, index) => row !== state.rows[index])) update({ rows })
    },
    async selectPeriod(period: FlowPeriod) { if (connected && !state.mutation) { update({ period }); await statistics() } },
    async selectArea(id: string | null | undefined) { if (connected && !state.mutation) { cancel('area'); update({ selectedArea: id === undefined ? null : { id }, area: null, areaError: null }); if (id !== undefined) await area() } },
    async setTimezone(zone: string | null) { if (connected && !state.mutation) { update({ timezone: zone }); await Promise.all([statistics(), area()]) } },
    editLegacy: (id: string, input: HistoryEdit) => mutate(signal => api.editLegacy(id, input, signal), 'saving'),
    removeLegacy: (id: string) => mutate(signal => api.removeLegacy(id, signal), 'deleting'),
    attribute: (input: AttributionEdit) => mutate(signal => api.attribute(input, signal), 'saving'),
    prepareCorrection() { if (!state.mutation) update({ correctionBlocked: null, error: null, notice: '' }) },
    correctNative: (input: NativeSegmentCorrection) => mutate(signal => api.correctNative(input, signal), 'saving', input),
    deleteNative: (input: NativeSegmentDeletion) => mutate(signal => api.deleteNative(input, signal), 'deleting', input),
  }
}
