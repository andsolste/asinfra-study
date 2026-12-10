import { useId, useRef, useState } from 'react'
import { FLOW_NOTE_LIMIT, FlowNoteError, normalizeFlowNote } from '../lib/flow-notes'
import type { FlowNoteActions } from '../lib/flow-notes'
import type { FlowWorkSegment } from '../types/flow'

export default function PeriodNoteEditor({ segment, actions, onDirtyChange }: {
  segment: FlowWorkSegment; actions: FlowNoteActions; onDirtyChange?: (dirty: boolean) => void
}) {
  const id = useId()
  const [expected, setExpected] = useState(segment.notes ?? null)
  const [draft, setDraft] = useState(segment.notes ?? '')
  const [observed, setObserved] = useState(segment.notes ?? null)
  const [error, setError] = useState<FlowNoteError | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const notes = normalizeFlowNote(draft), dirty = notes !== expected
  const tooLong = notes !== null && Array.from(notes).length > FLOW_NOTE_LIMIT
  const incoming = segment.notes ?? null
  if (incoming !== observed) {
    setObserved(incoming)
    if (!dirty && !busy && !error) {
      setExpected(incoming)
      setDraft(incoming ?? '')
      setStatus('')
    }
  }

  function install(value: string | null) {
    setExpected(value)
    setDraft(value ?? '')
    setError(null)
    onDirtyChange?.(false)
  }

  async function update(reload: boolean) {
    if (writing.current || (!reload && (!dirty || tooLong || error?.reload))) return
    writing.current = true
    setBusy(true)
    setStatus('')
    try {
      if (reload) {
        install(await actions.read(segment.id, expected))
        setStatus('Lagret notat hentet.')
      } else {
        await actions.save({ segmentId: segment.id, expected, notes })
        install(notes)
        setStatus(notes ? 'Notatet er lagret.' : 'Notatet er fjernet.')
      }
    } catch (cause) {
      setError(cause instanceof FlowNoteError ? cause : new FlowNoteError('Kunne ikke bekrefte notatet. Hent lagret notat før du prøver igjen.', true))
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  return <div className="flow-note-editor">
    <div className="auth-field">
      <label htmlFor={id}>Hva har du jobbet med? (valgfritt)</label>
      <textarea id={id} rows={2} value={draft} disabled={busy} aria-describedby={id + '-limit'}
        onChange={event => {
          const value = event.target.value
          setDraft(value)
          setStatus('')
          onDirtyChange?.(normalizeFlowNote(value) !== expected)
        }} />
      <p className="timer-meta" id={id + '-limit'}>Maks {FLOW_NOTE_LIMIT} tegn. Lagre tomt for å fjerne notatet.</p>
    </div>
    <div className="subject-actions">
      <button type="button" className="secondary-button" disabled={busy || !dirty || tooLong || !!error?.reload}
        onClick={() => void update(false)}>Lagre notat</button>
      {error?.reload ? <button type="button" className="text-button" disabled={busy} onClick={() => void update(true)}>
        {dirty ? 'Forkast utkast og hent lagret notat' : 'Hent lagret notat'}
      </button> : dirty && <button type="button" className="text-button" disabled={busy} onClick={() => { install(expected); setStatus('') }}>Tilbakestill notat</button>}
    </div>
    {tooLong && <p role="alert" className="auth-error">Notatet kan ha maks {FLOW_NOTE_LIMIT} tegn.</p>}
    {error && <p role="alert" className="auth-error">{error.message}</p>}
    {(busy || status) && <p role="status" className="timer-meta">{busy ? 'Oppdaterer notat …' : status}</p>}
  </div>
}
