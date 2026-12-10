import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { FlowWorkspaceData } from '../hooks/useFlowWorkDay'
import type { FlowHistoryData } from '../hooks/useFlowHistory'
import { activityName, activityUsable, flowDurations } from '../lib/flow-work'
import type { FlowActivity } from '../lib/flow-work'
import { dayDetails } from '../lib/day-details'
import type { DayPeriodEditor } from '../lib/day-details'
import type { NativeSegmentCorrection, NativeSegmentDeletion } from '../lib/native-period'
import { pauseActivityCommand, startActivityCommand } from '../lib/flow-activity'
import { formatDuration } from '../lib/study-sessions'
import DetailPanel from './DetailPanel'
import FlowFeedback from './FlowFeedback'
import NativePeriodForm from './NativePeriodForm'
import PeriodNoteEditor from './PeriodNoteEditor'
import type { FlowNoteActions } from '../lib/flow-notes'

export default function FlowTimer({ data, organizationVersion, onCutover, active = true, fallbackFocus, mutationBusy = false, history, onCorrect, onDelete, focus, notes }: {
  data: FlowWorkspaceData; organizationVersion: readonly { id: string }[]; onCutover: () => void; active?: boolean; fallbackFocus?: HTMLElement | null; mutationBusy?: boolean
  history?: FlowHistoryData; onCorrect?: (input: NativeSegmentCorrection) => Promise<boolean>
  onDelete?: (input: NativeSegmentDeletion) => Promise<boolean>
  focus?: ReactNode
  notes?: FlowNoteActions
}) {
  const [editor, setEditor] = useState<DayPeriodEditor | null>(null)
  const [correcting, setCorrecting] = useState(false)
  const current = data.data?.current ?? null
  const open = current?.segments.find(s => s.ended_at === null)
  const last = open ?? current?.segments.at(-1)
  const lastActivity: FlowActivity = { areaId: last?.area_id ?? null, taskId: last?.task_id ?? null }
  const names = activityName(lastActivity, data.catalog)
  const lastUsable = Boolean(last) && activityUsable(lastActivity, data.catalog)
  const serverNow = Math.max(data.now, data.data ? Date.parse(data.data.server_time) : 0)
  const totals = current ? flowDurations(current, serverNow) : { work: 0, elapsed: 0, pause: 0, current: 0 }
  const periodTime = open ? totals.current : current && last ? flowDurations({ ...current, segments: [last] }, serverNow).work : 0
  const { snapshot: detailDay, stale: staleEditor } = dayDetails(current, data.closed ?? null, history?.rows ?? [], editor, ['running', 'paused', 'idle'].includes(data.phase))
  const detailTotals = detailDay ? flowDurations(detailDay, serverNow) : totals
  const busy = data.phase === 'loading' || data.phase === 'recovering'
  const panelBusy = busy || mutationBusy || correcting || !!history?.mutation
  const disabled = busy || data.phase === 'error' || mutationBusy || correcting
  const timerDisabled = data.phase === 'loading' || data.phase === 'error' || mutationBusy || correcting
    || !!data.pending || !!data.timerWaiting
  const correctionUnavailable = disabled || !!data.pending || history?.status !== 'ready' || !!history?.loadingMore || !!history?.mutation
  const [panel, setPanel] = useState<'activity' | 'day' | null>(null)
  const [areaId, setAreaId] = useState('')
  const [taskId, setTaskId] = useState('')
  const [validation, setValidation] = useState<string | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const heading = useRef<HTMLHeadingElement | null>(null)
  const periodHeading = useRef<HTMLHeadingElement | null>(null)
  const editorOpener = useRef<HTMLButtonElement | null>(null)
  const legacyWasActive = useRef(false)
  const activeAreas = data.catalog.areas.filter(a => !a.is_archived)
  const tasks = data.catalog.tasks.filter(t => t.status === 'active' && t.area_id === (areaId || null))
  const local = (timestamp: string) => new Date(timestamp).toLocaleString(undefined, {
    timeZone: detailDay?.work_day.timezone, dateStyle: 'short', timeStyle: 'short',
  })
  useEffect(() => { void data.reload() }, [organizationVersion, data.reload])
  useEffect(() => { if (!active && !panelBusy) { setPanel(null); setEditor(null) } }, [active, panelBusy])
  useEffect(() => {
    if (data.data?.legacy_active) legacyWasActive.current = true
    else if (current && legacyWasActive.current) { legacyWasActive.current = false; onCutover() }
  }, [data.data, current, onCutover])

  function closePanel() { setPanel(null); setEditor(null) }
  function closeEditor() {
    setEditor(null)
    requestAnimationFrame(() => {
      const target = editorOpener.current
      if (target?.isConnected && target.getClientRects().length && !target.disabled) target.focus()
      else periodHeading.current?.focus()
    })
  }
  async function changePeriod(input: NativeSegmentCorrection | NativeSegmentDeletion) {
    if (staleEditor || correctionUnavailable) return false
    setCorrecting(true)
    try { return ('desired' in input ? await onCorrect?.(input) : await onDelete?.(input)) ?? false }
    finally { setCorrecting(false) }
  }

  function showActivity(element: HTMLElement) {
    opener.current = element; setValidation(null)
    const usable = activityUsable(lastActivity, data.catalog)
    setAreaId(usable ? lastActivity.areaId ?? '' : '')
    setTaskId(usable ? lastActivity.taskId ?? '' : '')
    setPanel('activity')
  }
  async function choose(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault(); setValidation(null)
    try {
      const activity = { areaId: areaId || null, taskId: taskId || null }
      if (!activityUsable(activity, data.catalog)) throw new Error('Aktiviteten er ikke tilgjengelig. Velg et aktivt område eller en aktiv oppgave.')
      if (await data.dispatch(startActivityCommand(activity, data.data, data.catalog))) setPanel(null)
    } catch (error) { setValidation(error instanceof Error ? error.message : 'Kontroller aktiviteten.') }
  }
  async function pause() {
    const command = pauseActivityCommand(data.data)
    if (command?.kind !== 'activity') return
    await data.dispatchTimer(command)
    heading.current?.focus()
  }
  async function resume(element: HTMLElement) {
    if (!last || !activityUsable(lastActivity, data.catalog)) { showActivity(element); return }
    const command = startActivityCommand(lastActivity, data.data, data.catalog)
    if (command.kind !== 'activity' || command.expectedId !== null) return
    await data.dispatchTimer(command)
    heading.current?.focus()
  }
  const status = { loading: 'Henter Flow-dagen …', idle: 'Klar til å arbeide', running: 'Arbeider',
    paused: 'Pauset', recovering: 'Kontrollerer status …', error: 'Status må kontrolleres' }[data.phase]
  const timerStatus = data.timerWaiting ?? (data.pending?.kind === 'activity'
    ? data.pending.nextId === null ? 'pause' : data.pending.expectedId === null ? 'resume' : null : null)
  const statusText = data.phase === 'recovering' && timerStatus
    ? timerStatus === 'pause' ? 'Pauser …' : 'Fortsetter …'
    : status
  const notice = <FlowFeedback data={data} />

  return <>
    <section className="dashboard-panel timer-section flow-timer" aria-labelledby="flow-timer-title" aria-busy={busy}>
      <header className="panel-heading"><div><p className="section-label">Din Flow-dag</p>
        <h2 id="flow-timer-title" ref={heading} tabIndex={-1}>Arbeid i dag</h2></div>
        <p className={`timer-status is-${data.phase === 'error' ? 'error' : data.phase === 'running' ? 'running' : data.phase === 'paused' ? 'paused' : disabled ? 'loading' : 'ready'}`} role="status">{statusText}</p>
      </header>
      {notice}
      {current ? <div className="flow-current">
        <p className="section-label">{data.phase === 'running' ? 'Nå' : data.phase === 'paused' && lastUsable ? 'Nå · pauset' : 'Siste aktivitet'}</p>
        <h3 className="timer-subject">{lastActivity.taskId ? names.task : names.area}</h3>
        <p className="timer-description">{lastActivity.taskId ? names.area : 'Uten spesifikk oppgave'}</p>
        {last && <p className="flow-period"><strong>{formatDuration(periodTime)}</strong><span>{open ? 'denne arbeidsperioden' : 'siste arbeidsperiode'}</span></p>}
        {!open && !lastUsable && <p className="timer-meta">Siste aktivitet er ikke lenger tilgjengelig. Velg en ny aktivitet.</p>}
        <div className="subject-actions timer-controls">
          {(open || lastUsable) && <button key={`${current.work_day.id}:${open ? 'pause' : 'resume'}:${last?.id}`}
            type="button" disabled={timerDisabled} onClick={event => { if (open) void pause(); else void resume(event.currentTarget) }}>{open ? 'Pause' : 'Fortsett'}</button>}
          <button type="button" className={open || lastUsable ? 'secondary-button' : undefined} disabled={disabled}
            onClick={event => showActivity(event.currentTarget)}>{!open && !lastUsable ? 'Velg ny aktivitet' : 'Bytt aktivitet'}</button>
        </div>
        {open && notes && <details className="flow-active-note" key={open.id}>
          <summary>{open.notes ? 'Rediger notat' : 'Legg til notat'}</summary>
          <PeriodNoteEditor segment={open} actions={notes} />
        </details>}
      </div> : <div className="flow-idle">
        <p>Velg en aktivitet, eller start en oppgave fra Neste. Ingen tid teller før du begynner.</p>
        <button type="button" disabled={disabled || !data.data?.next_boundary_at} onClick={event => showActivity(event.currentTarget)}>Velg hva du skal jobbe med</button>
        {data.data && !data.data.next_boundary_at && <p role="alert">Tidssonen kan ikke brukes. Kontroller systemets tidssone og hent status på nytt.</p>}
        {data.data?.legacy_active && <p className="timer-meta">Du har en tidligere økt som fortsatt pågår eller er pauset. Den avsluttes og lagres atomisk når du begynner med en Flow-aktivitet.</p>}
      </div>}
      <button type="button" className="flow-total" data-prominent={!open} aria-haspopup="dialog" aria-controls="flow-details"
        aria-label={`Vis dagsdetaljer. Arbeid i dag ${formatDuration(totals.work)}`} disabled={!data.data}
        onClick={event => { opener.current = event.currentTarget; setPanel('day') }}>
        <span className="clock-label">Arbeid totalt i dag</span><span className="clock-value">{formatDuration(totals.work)}</span><span className="clock-label">Vis dagsdetaljer →</span>
      </button>
      {focus}
      <button type="button" className="text-button timer-refresh" disabled={busy} onClick={() => void data.reload()}>Hent status på nytt</button>
    </section>
    <DetailPanel id="flow-details" open={panel !== null} title={panel === 'day' ? 'Dagsdetaljer' : 'Velg aktivitet'}
      busy={panelBusy} hasForms={editor !== null} returnFocus={opener.current} fallbackFocus={active ? heading.current : fallbackFocus} onClose={closePanel}>
      {panel === 'activity' && <form className="flow-picker" onSubmit={choose}>
        {notice}
        <fieldset disabled={disabled}><legend className="sr-only">Velg hva du skal jobbe med</legend>
          <div className="auth-field"><label htmlFor="flow-area">Område</label>
            <select id="flow-area" value={areaId} onChange={event => { setAreaId(event.target.value); setTaskId('') }}>
              <option value="">Annet</option>{activeAreas.map(a => <option key={a.id} value={a.id}>{a.code ? a.code + ' – ' : ''}{a.name}</option>)}
            </select></div>
          {data.catalog.tasks.some(t => t.status === 'active') && <div className="auth-field"><label htmlFor="flow-task">Oppgave (valgfri)</label>
            <select id="flow-task" value={taskId} onChange={event => setTaskId(event.target.value)}>
              <option value="">Ingen spesifikk oppgave</option>{tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
            </select></div>}
          <p className="timer-meta">Oppgave er valgfritt. Annet registrerer arbeid uten et navngitt område.</p>
          {data.data?.legacy_active && <p>Den tidligere økten lagres før Flow-arbeidet begynner. Eksisterende arbeid beholdes.</p>}
          <button type="submit">{current ? 'Arbeid med valgt aktivitet' : 'Begynn å arbeide'}</button>
        </fieldset>
        {validation && <p className="auth-error" role="alert">{validation}</p>}
      </form>}
      {panel === 'day' && <div className="flow-day-details">
        {data.error && notice}
        {detailDay ? <>
          <p>{detailDay.work_day.logical_date} · {detailDay.work_day.timezone}{detailDay.work_day.ended_at && ' · Sist avsluttede dag i denne fanen'}</p>
          <p className="timer-meta">Dagen avsluttes ved {local(detailDay.work_day.cutoff_at)}. Pause er nok når du er ferdig for nå.</p>
          <dl className="flow-day-metrics"><div><dt>Faktisk arbeidstid</dt><dd>{formatDuration(detailTotals.work)}</dd></div>
            <div><dt>Dagen startet</dt><dd>{detailDay.segments.length ? local(detailDay.work_day.started_at) : 'Ingen registrert start'}</dd></div>
            <div><dt>Pause</dt><dd>{formatDuration(detailTotals.pause)}</dd></div></dl>
          <h3 ref={periodHeading} tabIndex={-1}>Arbeidsperioder</h3><p className="timer-meta">Gap mellom arbeidsperiodene er pauser. Tiden før første aktivitet teller ikke. Pause en pågående periode før du redigerer den.</p>
          {history?.listError && <div role="alert"><p className="auth-error">{history.listError}</p>
            <button type="button" className="secondary-button" disabled={panelBusy} onClick={() => { void history.reload(); void data.reload() }}>Hent grunnlag på nytt</button></div>}
          {history?.notice && <p role="status">{history.notice}</p>}
          {!detailDay.segments.length && <p>Ingen registrerte arbeidsperioder.</p>}
          <ol className="flow-period-list">{detailDay.segments.map(s => {
            const label = activityName({ areaId: s.area_id, taskId: s.task_id }, data.catalog)
            return <li key={s.id}><p><time dateTime={s.started_at}>{local(s.started_at)}</time> → {s.ended_at ? <time dateTime={s.ended_at}>{local(s.ended_at)}</time> : 'Pågår'}</p>
              <strong>{label.area}</strong>{s.task_id && <p>{label.task}</p>}
              {s.notes && <p className="flow-period-note">{s.notes}</p>}
              {s.ended_at && history && onCorrect && <button type="button" className="text-button" disabled={correctionUnavailable || !!editor}
                aria-label={`Rediger arbeidsperiode fra ${local(s.started_at)}`}
                onClick={event => {
                  if (correctionUnavailable || editor) return
                  editorOpener.current = event.currentTarget; history.prepareCorrection(); setEditor({ snapshot: detailDay, segment: s })
                }}>Rediger</button>}
              {editor?.segment.id === s.id && history && <NativePeriodForm key={s.id} snapshot={editor.snapshot} segment={editor.segment}
                catalog={data.catalog} now={() => serverNow} busy={correcting || history.mutation !== null}
                blocked={staleEditor || history.correctionBlocked === s.id} disabled={correctionUnavailable}
                error={staleEditor ? 'Arbeidsperioden er endret. Avbryt og åpne editoren fra oppdatert status.' : history.error}
                onSave={changePeriod} onDelete={onDelete && changePeriod} onClose={closeEditor} notes={notes} />}
            </li>
          })}</ol>
        </> : <p>Ingen aktiv Flow-dag. Arbeid i dag er 0 min. En ny dag opprettes først når du begynner å arbeide.</p>}
      </div>}
    </DetailPanel>
  </>
}
