import { memo, useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useShallow } from 'zustand/react/shallow'
import type { ShippingFeatureSummary, ShippingOverview } from '@/api/client'
import { useLocale, useT } from '@/lib/i18n'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { useParticipants } from '@/stores/participants'
import { useShipping } from '@/stores/shipping'
import { dateTime } from '../../format'
import { haptic } from '../../haptics'
import { useParallax } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { getRoute, goBack, href, linkClick, navigate, SHIP_NEW, useRoute, withRoute, type Route } from '../../router'
import { IChevronLeft, IEye, IPlus } from '../../ui/icons'
import { Dialog, dialogOpen, IconButton, INERT, menuOpen, Spinner, SPRING_PUSH } from '../../ui/primitives'
import { Feature, Picks, Progress, Status, toggle, track, type Focus } from './Feature'
import { detailState, FEATURE_STATUS, featureTone, LEVEL, READBACK, READBACK_TONE } from './model'
import './shipping.css'

type Open = (focus: Focus | null) => void

function useLastShippingRoute(): Route {
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'shipping') last.current = live
  return last.current
}

const LIST = href({ section: 'shipping' })

function openNew(): void {
  navigate(withRoute(getRoute(), { params: { [SHIP_NEW]: '1' } }))
}

function follow(e: MouseEvent<HTMLAnchorElement>, onOpen: Open, focus: Focus | null): void {
  onOpen(focus)
  linkClick(e)
}

const FeatureRow = memo(function FeatureRow({ f, active, onOpen }: { f: ShippingFeatureSummary; active: boolean; onOpen: Open }) {
  const t = useT()
  const progress = t('ship.rowProgress', { passed: f.passedSquares, required: f.requiredSquares })
  return (
    <a href={href({ section: 'shipping', id: f.id })} onClick={(e) => follow(e, onOpen, null)} className="nx-room nx-ship__row" aria-current={active ? 'page' : undefined} data-haptic>
      <span className="nx-room__main">
        <span className="nx-room__top">
          <span className="nx-room__title">{f.title}</span>
          <Status tone={featureTone(f)}>{t(FEATURE_STATUS[f.status])}</Status>
        </span>
        <Progress passed={f.passedSquares} failed={f.failedSquares} required={f.requiredSquares} label={progress} />
        <span className="nx-room__preview">
          {progress}
          {f.failedSquares > 0 && <> · <span className="nx-ship__bad">{t('ship.failedN', { n: f.failedSquares })}</span></>}
          {' · '}{t('ship.riskIs', { level: t(LEVEL[f.riskLevel]) })}
        </span>
      </span>
    </a>
  )
})

function List({ route, overview, phone, onOpen }: { route: Route; overview: ShippingOverview; phone: boolean; onOpen: Open }) {
  const t = useT()
  const locale = useLocale()
  const empty = overview.features.length === 0 && overview.dueReadbacks.length === 0
  return (
    <aside className="nx-sidebar nx-ship__list" data-phone={phone || undefined} aria-label={t('nav.ship')}>
      <header className="nx-sidebar__head">
        <MeAvatar phone={phone} />
        <IconButton className="nx-ship__new" ring={phone} label={t('ship.newFeature')} onClick={openNew}><IPlus /></IconButton>
      </header>
      <div className="nx-ship__lscroll nx-scroll">
        {phone && <div className="nx-sidebar__clear" />}
        {empty ? (
          <div className="nx-empty nx-ship__fill">
            <b>{t('ship.emptyTitle')}</b>
            {t('ship.emptyBody')}
            <button type="button" className="nx-btn nx-btn--primary nx-btn--sm" onClick={openNew}><IPlus />{t('ship.newFeature')}</button>
          </div>
        ) : (
          <div className="nx-rooms">
            {overview.dueReadbacks.map((d) => (
              <a
                key={d.id}
                href={href({ section: 'shipping', id: d.featureId })}
                onClick={(e) => follow(e, onOpen, { id: d.featureId, section: 'releases', n: Date.now() })}
                className="nx-room nx-ship__row nx-ship__due"
                data-haptic
              >
                <span className="nx-ship__dueicon" aria-hidden><IEye /></span>
                <span className="nx-room__main">
                  <span className="nx-room__top">
                    <span className="nx-room__title">{t(d.readbackStatus === 'overdue' ? 'ship.readbackOverdue' : 'ship.readbackDue')}</span>
                    <Status tone={READBACK_TONE[d.readbackStatus]}>{t(READBACK[d.readbackStatus])}</Status>
                  </span>
                  <span className="nx-room__preview">{d.featureTitle} · {t('ship.dueBy', { time: dateTime(d.readbackDueAt, locale) })}</span>
                </span>
              </a>
            ))}
            {overview.features.map((f) => <FeatureRow key={f.id} f={f} active={!phone && f.id === route.id} onOpen={onOpen} />)}
          </div>
        )}
      </div>
    </aside>
  )
}

function Detail({ route, phone, focus }: { route: Route; phone: boolean; focus: Focus | null }) {
  const t = useT()
  const id = route.id
  const feature = useShipping((s) => (id ? s.details[id] : undefined))
  const loadingId = useShipping((s) => s.loadingFeatureId)
  const error = useShipping((s) => s.error)
  const state = detailState({ id, loaded: feature !== undefined, loadingId, error })
  if (state === 'feature' && feature) return <Feature key={feature.id} feature={feature} phone={phone} focus={focus} />
  const bar = phone && (
    <header className="nx-ship__bar">
      <IconButton label={t('ship.back')} onClick={() => goBack(LIST)}><IChevronLeft /></IconButton>
    </header>
  )
  if (state === 'opening') {
    return <div className="nx-ship__feature">{bar}<div className="nx-empty nx-ship__fill" aria-busy="true"><Spinner large />{t('ship.opening')}</div></div>
  }
  if (state === 'failed' && id) {
    return (
      <div className="nx-ship__feature">
        {bar}
        <div className="nx-empty nx-ship__fill" role="alert">
          <b>{t('ship.openFailed')}</b>
          {error}
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => void useShipping.getState().select(id)}>{t('common.tryAgain')}</button>
        </div>
      </div>
    )
  }
  return <div className="nx-empty nx-ship__fill"><b>{t('ship.pickTitle')}</b>{t('ship.pickBody')}</div>
}

const BLANK = { title: '', problem: '', desiredOutcome: '', contractSummary: '', builderIds: [] as string[] }

function Create({ route, phone }: { route: Route; phone: boolean }) {
  const t = useT()
  const here = useRoute().section === 'shipping'
  const open = here && route.search.has(SHIP_NEW)
  const saving = useShipping((s) => s.saving)
  const error = useShipping((s) => s.error)
  const people = useParticipants(useShallow((s) => Object.values(s.byId).filter((p) => !p.departedAt)))
  const [form, setForm] = useState(BLANK)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open) return
    setForm(BLANK)
    setFailed(false)
  }, [open])
  const close = () => goBack(withRoute(getRoute(), { params: { [SHIP_NEW]: null } }))
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const title = form.title.trim()
    if (!title || saving) return
    setFailed(false)
    try {
      await useShipping.getState().createFeature({ ...form, title })
    } catch {
      haptic('error')
      setFailed(true)
      return
    }
    haptic('success')
    track('shipping_feature_created', { builder_count: form.builderIds.length })
    const r = getRoute()
    if (r.section !== 'shipping') return
    if (r.search.has(SHIP_NEW)) navigate(withRoute(r, { id: useShipping.getState().selectedId, params: { [SHIP_NEW]: null } }), { replace: true })
    else void useShipping.getState().select(r.id)
  }
  const area = (key: 'problem' | 'desiredOutcome' | 'contractSummary', label: string, placeholder: string) => (
    <label className="nx-field">
      <span className="nx-field__label">{label}</span>
      <textarea className="nx-input" rows={2} placeholder={placeholder} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </label>
  )
  return (
    <Dialog open={open} onClose={close} title={t('ship.newFeature')} full={phone}>
      <form className="nx-form" onSubmit={(e) => void submit(e)}>
        <label className="nx-field">
          <span className="nx-field__label">{t('ship.fieldTitle')}</span>
          <input className="nx-input" autoFocus placeholder={t('ship.titlePh')} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </label>
        {area('problem', t('ship.problem'), t('ship.problemPh'))}
        {area('desiredOutcome', t('ship.outcome'), t('ship.outcomePh'))}
        {area('contractSummary', t('ship.scope'), t('ship.scopePh'))}
        <div className="nx-field">
          <span className="nx-field__label">{t('ship.buildersPick')}</span>
          <Picks people={people} ids={form.builderIds} onToggle={(id) => setForm({ ...form, builderIds: toggle(form.builderIds, id) })} />
        </div>
        {failed && error && <p className="nx-form__error" role="alert">{error}</p>}
        <div className="nx-form__actions">
          <button type="button" className="nx-btn" onClick={close}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={!form.title.trim() || saving} aria-busy={saving || undefined}>
            {saving && <Spinner />}{t('ship.create')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function useEscapeBack(open: boolean): void {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen() && !menuOpen()) goBack(LIST)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
}

function Stack({ route, overview, focus, onOpen }: { route: Route; overview: ShippingOverview; focus: Focus | null; onOpen: Open }) {
  const open = route.id !== null
  useEscapeBack(open)
  const swipe = useSwipeBackProps(() => goBack(LIST))
  const listX = useParallax(swipe.x)
  return (
    <>
      <motion.div className="nx-phone__base" style={{ x: open ? listX : 0 }} {...(open ? INERT : {})}>
        <List route={route} overview={overview} phone onOpen={onOpen} />
      </motion.div>
      <AnimatePresence>
        {open && (
          <motion.div
            key="feature"
            className="nx-phone__pushed"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={SPRING_PUSH}
            {...swipe.props}
          >
            <Detail route={route} phone focus={focus} />
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

export function ShippingSection({ stack }: { stack: boolean }) {
  const t = useT()
  const route = useLastShippingRoute()
  const here = useRoute().section === 'shipping'
  const overview = useShipping((s) => s.overview)
  const error = useShipping((s) => s.error)
  const failed = useShipping((s) => !s.overview && !s.loadingOverview && s.error !== null)
  const first = overview?.features[0]?.id ?? null
  const ready = overview !== null
  const [focus, setFocus] = useState<Focus | null>(null)

  useEffect(() => { void useShipping.getState().load() }, [])
  useEffect(() => {
    if (here && route.id !== useShipping.getState().selectedId) void useShipping.getState().select(route.id)
  }, [here, route.id, ready])
  useEffect(() => {
    if (here && !stack && !route.id && first) navigate(withRoute(getRoute(), { id: first }), { replace: true })
  }, [here, stack, route.id, first])

  if (!overview) {
    return (
      <div className="nx-ship__wait" data-phone={stack || undefined}>
        <header className="nx-sidebar__head"><MeAvatar phone={stack} /></header>
        {failed ? (
          <div className="nx-empty nx-ship__fill" role="alert">
            <b>{t('ship.loadFailed')}</b>
            {t('ship.loadFailedBody')}
            {error && <span className="nx-mono">{error}</span>}
            <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => void useShipping.getState().load(true)}>{t('common.tryAgain')}</button>
          </div>
        ) : (
          <div className="nx-empty nx-ship__fill" aria-busy="true"><Spinner large />{t('ship.loading')}</div>
        )}
      </div>
    )
  }

  if (stack) {
    return (
      <>
        <Stack route={route} overview={overview} focus={focus} onOpen={setFocus} />
        <Create route={route} phone />
      </>
    )
  }
  return (
    <div className="nx-ship">
      <List route={route} overview={overview} phone={false} onOpen={setFocus} />
      <main className="nx-ship__detail" aria-label={t('nav.ship')}><Detail route={route} phone={false} focus={focus} /></main>
      <Create route={route} phone={false} />
    </div>
  )
}
