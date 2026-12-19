import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const testFileDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testFileDir, '../../..')
const fakeGh = resolve(testFileDir, 'fixtures/release-fake-gh.mjs')

const upstreamBody = '### Changes\nfix: keep cards in a thread as wide as before'

let bin = ''
let runCounter = 0

before(async () => {
  bin = await mkdtemp(join(tmpdir(), 'cumora-release-mirror-'))
  await writeFile(join(bin, 'gh'), `#!/bin/sh\nexec '${process.execPath}' '${fakeGh}' "$@"\n`, { mode: 0o755 })
})

after(async () => {
  await rm(bin, { recursive: true, force: true })
})

interface Scenario {
  targetHasRelease?: boolean
  upstreamPublishedAfterViews?: number | null
  upstreamLatest?: string
  createError?: string
  targetHasReleaseAfterFailedCreate?: boolean
}

interface MirrorRun {
  code: number | null
  stdout: string
  calls: string[][]
  upstreamViews: number
}

async function mirror(scenario: Scenario, { waitSeconds = 5, tag = 'v1.2.3' } = {}): Promise<MirrorRun> {
  const statePath = join(bin, `state-${runCounter++}.json`)
  const state = {
    calls: [],
    upstreamViews: 0,
    upstreamBody,
    upstreamLatest: 'v1.2.3',
    upstreamLatestBefore: 'v1.2.2',
    upstreamPublishedAfterViews: 0,
    targetHasRelease: false,
    createError: null,
    targetHasReleaseAfterFailedCreate: false,
    ...scenario,
  }
  await writeFile(statePath, JSON.stringify(state))
  const args = ['scripts/mirror-release.mjs', tag, 'yetone/cumora', '--wait-seconds', String(waitSeconds), '--poll-seconds', '0.01']
  const child = spawn(process.execPath, args, {
    cwd: repoRoot,
    // PATH holds only the fake, so the real gh and its stored login stay out of reach.
    env: { PATH: bin, HOME: bin, FAKE_GH_STATE: statePath },
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10_000,
  })
  let stdout = ''
  child.stdout.on('data', (chunk) => {
    stdout += chunk
  })
  const [code] = (await once(child, 'close')) as [number | null]
  const result = JSON.parse(await readFile(statePath, 'utf8')) as { calls: string[][]; upstreamViews: number }
  return { code, stdout, calls: result.calls, upstreamViews: result.upstreamViews }
}

function creates(run: MirrorRun): string[][] {
  return run.calls.filter(([command, subcommand]) => command === 'release' && subcommand === 'create')
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

test('a tag that already has a release here is left alone without waiting for the build', async () => {
  const run = await mirror({ targetHasRelease: true, upstreamPublishedAfterViews: null })
  assert.equal(run.code, 0)
  assert.equal(run.upstreamViews, 0)
  assert.deepEqual(creates(run), [])
})

test('waits until cumora-releases publishes, then creates the release from the existing tag with its notes', async () => {
  const run = await mirror({ upstreamPublishedAfterViews: 2 })
  assert.equal(run.code, 0)
  assert.equal(run.upstreamViews, 3)
  const [create, ...extra] = creates(run)
  assert.deepEqual(extra, [])
  assert.equal(create[2], 'v1.2.3')
  assert.equal(flag(create, '--repo'), 'yetone/cumora')
  assert.ok(create.includes('--verify-tag'), 'the release must never create a missing tag')
  assert.equal(flag(create, '--title'), 'Cumora v1.2.3')
  const notes = flag(create, '--notes') ?? ''
  assert.ok(notes.startsWith('[Download installers / 下载安装包](https://github.com/yetone/cumora-releases/releases/tag/v1.2.3)'))
  assert.ok(notes.includes(upstreamBody))
})

test('the copy is Latest only while the same tag is Latest on cumora-releases', async () => {
  const current = await mirror({ upstreamLatest: 'v1.2.3' })
  const older = await mirror({ upstreamLatest: 'v1.3.0' })
  assert.ok(creates(current)[0].includes('--latest=true'))
  assert.ok(creates(older)[0].includes('--latest=false'))
})

test('creates nothing and fails when cumora-releases never publishes the tag', async () => {
  const run = await mirror({ upstreamPublishedAfterViews: null }, { waitSeconds: 0.05 })
  assert.equal(run.code, 1)
  assert.match(run.stdout, /^::error::yetone\/cumora-releases did not publish v1\.2\.3/m)
  assert.deepEqual(creates(run), [])
})

test('an empty tag fails before calling gh, because gh would read it as the latest release', async () => {
  const run = await mirror({}, { tag: '' })
  assert.equal(run.code, 1)
  assert.match(run.stdout, /^::error::usage: /m)
  assert.deepEqual(run.calls, [])
})

test('a release that another run created first counts as done', async () => {
  const run = await mirror({ createError: 'HTTP 422: Validation Failed (already_exists)', targetHasReleaseAfterFailedCreate: true })
  assert.equal(run.code, 0)
})

test('any other create failure fails the job with gh\'s message', async () => {
  const run = await mirror({ createError: 'HTTP 403: Resource not accessible by integration' })
  assert.equal(run.code, 1)
  assert.match(run.stdout, /^::error::gh release create failed: HTTP 403/m)
})
