import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ShippingRelease } from '../src/api/client'
import { actionInput, detailState, nextStatus, releaseActions, sectionFor } from '../src/next/sections/shipping/model'

describe('Ship detail', () => {
  it('asks to pick a feature when none is selected, even while nothing loads', () => {
    assert.equal(detailState({ id: null, loaded: false, loadingId: null, error: null }), 'pick')
    assert.equal(detailState({ id: null, loaded: false, loadingId: null, error: 'boom' }), 'pick')
  })

  it('opens, fails and shows the selected feature', () => {
    assert.equal(detailState({ id: 'f1', loaded: false, loadingId: null, error: null }), 'opening')
    assert.equal(detailState({ id: 'f1', loaded: false, loadingId: 'f1', error: null }), 'opening')
    assert.equal(detailState({ id: 'f1', loaded: false, loadingId: null, error: 'not found' }), 'failed')
    assert.equal(detailState({ id: 'f1', loaded: true, loadingId: 'f1', error: 'stale' }), 'feature')
  })

  it('opens a feature at the section its status is about', () => {
    assert.equal(sectionFor('verifying'), 'squares')
    for (const s of ['ready', 'releasing', 'watching'] as const) assert.equal(sectionFor(s), 'releases')
    assert.equal(sectionFor('learned'), 'learn')
    assert.equal(sectionFor('draft'), 'contract')
  })

  it('hides the move button where release actions or a pause own the status, and loops learned back to building', () => {
    for (const s of ['ready', 'releasing', 'paused', 'archived'] as const) assert.equal(nextStatus(s), null)
    assert.equal(nextStatus('learned'), 'building')
    assert.equal(nextStatus('watching'), 'learned')
  })
})

describe('Ship releases', () => {
  const release = (patch: Partial<ShippingRelease>) => ({ environment: 'staging', status: 'planned', readbackStatus: 'pending', ...patch }) as ShippingRelease

  it('offers readbacks only on a succeeded production release still waiting for one', () => {
    assert.deepEqual(releaseActions(release({ environment: 'production', status: 'succeeded', readbackStatus: 'overdue' })), ['readback_pass', 'readback_fail', 'rollback'])
    assert.deepEqual(releaseActions(release({ environment: 'production', status: 'succeeded', readbackStatus: 'passed' })), ['rollback'])
    assert.deepEqual(releaseActions(release({ status: 'succeeded' })), ['rollback'])
    assert.deepEqual(releaseActions(release({ status: 'rolled_back' })), [])
  })

  it('sends evidence with outcomes and a reason with a rollback', () => {
    assert.deepEqual(actionInput('approve', 'ignored'), { action: 'approve' })
    assert.equal(actionInput('readback_fail', 'p95 doubled').evidence?.[0].note, 'p95 doubled')
    assert.deepEqual(actionInput('rollback', 'errors spiked'), { action: 'rollback', reason: 'errors spiked' })
  })
})
