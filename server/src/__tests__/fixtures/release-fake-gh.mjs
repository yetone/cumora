#!/usr/bin/env node

/*
 * A gh-shaped process for the release mirror tests. It answers only the calls
 * scripts/mirror-release.mjs makes, reads its scenario from the JSON file in
 * FAKE_GH_STATE, records every call there, and never talks to GitHub.
 */

import { readFileSync, writeFileSync } from 'node:fs'

const statePath = process.env.FAKE_GH_STATE
if (!statePath) {
  process.stderr.write('FAKE_GH_STATE is required\n')
  process.exit(2)
}

const state = JSON.parse(readFileSync(statePath, 'utf8'))
const args = process.argv.slice(2)
state.calls.push(args)

function finish(code, stdout, stderr = '') {
  writeFileSync(statePath, JSON.stringify(state))
  process.stdout.write(stdout)
  process.stderr.write(stderr)
  process.exit(code)
}

const [command, subcommand, tag] = args
const repo = args[args.indexOf('--repo') + 1]
const jq = args.includes('--jq') ? args[args.indexOf('--jq') + 1] : undefined
const published = () => state.upstreamPublishedAfterViews !== null && state.upstreamViews > state.upstreamPublishedAfterViews

if (command === 'release' && subcommand === 'view' && repo === 'yetone/cumora-releases') {
  state.upstreamViews += 1
  if (!published()) finish(1, '', 'release not found\n')
  finish(0, jq === '.body' ? `${state.upstreamBody}\n` : `${JSON.stringify({ body: state.upstreamBody })}\n`)
}
if (command === 'release' && subcommand === 'view') {
  if (state.targetHasRelease) finish(0, `{"tagName":"${tag}"}\n`)
  finish(1, '', 'release not found\n')
}
if (command === 'api' && subcommand === 'repos/yetone/cumora-releases/releases/latest') {
  const latest = published() ? state.upstreamLatest : state.upstreamLatestBefore
  finish(0, jq === '.tag_name' ? `${latest}\n` : `${JSON.stringify({ tag_name: latest })}\n`)
}
if (command === 'release' && subcommand === 'create') {
  if (state.createError) {
    state.targetHasRelease = state.targetHasReleaseAfterFailedCreate
    finish(1, '', `${state.createError}\n`)
  }
  state.targetHasRelease = true
  finish(0, `https://github.com/${repo}/releases/tag/${tag}\n`)
}
finish(2, '', `unexpected gh call: ${args.join(' ')}\n`)
