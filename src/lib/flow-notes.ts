import type { SupabaseClient } from '@supabase/supabase-js'
import type { FlowSnapshot } from './flow-work.ts'

export const FLOW_NOTE_LIMIT = 1000
export type FlowNote = string | null
export type FlowNoteChange = { segmentId: string; expected: FlowNote; notes: FlowNote }

export function normalizeFlowNote(value: string): FlowNote {
  return value.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '') || null
}

export class FlowNoteError extends Error {
  readonly reload: boolean
  constructor(message: string, reload = false) {
    super(message)
    this.reload = reload
  }
}

export function parseFlowNote(value: unknown): FlowNote {
  if (value === null) return null
  if (typeof value === 'string' && normalizeFlowNote(value) === value && Array.from(value).length <= FLOW_NOTE_LIMIT) return value
  throw new FlowNoteError('Kunne ikke bekrefte notatet. Hent lagret notat før du prøver igjen.', true)
}

export function createFlowNotesApi(client: Pick<SupabaseClient, 'rpc' | 'from'>) {
  return {
    async read(segmentId: string): Promise<FlowNote> {
      const { data, error } = await client.from('flow_work_segments').select('id,notes')
        .eq('id', segmentId).abortSignal(AbortSignal.timeout(15000)).maybeSingle()
      if (error || !data || data.id !== segmentId) throw new FlowNoteError('Kunne ikke hente notatet. Perioden kan ha blitt slettet.', true)
      return parseFlowNote(data.notes)
    },
    async save(change: FlowNoteChange): Promise<void> {
      const { data, error } = await client.rpc('flow_work_segment_save_notes', {
        p_segment_id: change.segmentId, p_expected_notes: change.expected, p_notes: change.notes,
      }).abortSignal(AbortSignal.timeout(15000))
      if (error?.code === '40001') throw new FlowNoteError('Notatet er endret i en annen fane. Hent lagret notat før du lagrer på nytt.', true)
      if (error?.code === '42501') throw new FlowNoteError('Arbeidsperioden er ikke lenger tilgjengelig.', true)
      if (error?.code === 'PGRST202' || error?.code === '42883') throw new FlowNoteError('Notater er ikke tilgjengelige på serveren ennå.')
      if (error?.code === '22023') throw new FlowNoteError(`Notatet kan ha maks ${FLOW_NOTE_LIMIT} tegn.`)
      if (error || data?.id !== change.segmentId || parseFlowNote(data.notes) !== change.notes) {
        throw new FlowNoteError('Kunne ikke bekrefte lagringen. Hent lagret notat før du prøver igjen.', true)
      }
    },
  }
}
export type FlowNoteActions = {
  read: (segmentId: string, expected: FlowNote) => Promise<FlowNote>
  save: (change: FlowNoteChange) => Promise<void>
}

// Apply a confirmed notes-only change without replacing timer or attribution
// data, or overwriting a newer note already observed by an independent read.
export function withFlowNote(snapshot: FlowSnapshot, change: FlowNoteChange): FlowSnapshot {
  if (change.notes === change.expected) return snapshot
  if (!snapshot.segments.some(s => s.id === change.segmentId && (s.notes ?? null) === change.expected)) return snapshot
  return { ...snapshot, segments: snapshot.segments.map(s => s.id === change.segmentId ? { ...s, notes: change.notes } : s) }
}
