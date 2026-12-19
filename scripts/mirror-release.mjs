// Usage: node scripts/mirror-release.mjs <tag> <owner/repo> --wait-seconds <n> --poll-seconds <n>
//
// Run by the mirror-release job in .github/workflows/release.yml. The
// repository_dispatch that starts the desktop build returns nothing to wait on,
// so this polls yetone/cumora-releases until it publishes the release for <tag>
// (it publishes only after uploading the installers), then creates a release
// for the same tag in <owner/repo> with the same notes.

import { execFile } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs, promisify } from 'node:util'

const UPSTREAM = 'yetone/cumora-releases'
const run = promisify(execFile)

async function gh(...args) {
  try {
    return (await run('gh', args, { timeout: 60_000 })).stdout
  } catch (error) {
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${error.stderr?.trim() || error.message}`)
  }
}

async function hasRelease(repo, tag) {
  try {
    await gh('release', 'view', tag, '--repo', repo, '--json', 'tagName')
    return true
  } catch {
    return false
  }
}

async function waitForUpstreamNotes(tag, waitSeconds, pollSeconds) {
  const deadline = Date.now() + waitSeconds * 1000
  for (;;) {
    try {
      return await gh('release', 'view', tag, '--repo', UPSTREAM, '--json', 'body', '--jq', '.body')
    } catch (error) {
      if (Date.now() >= deadline) {
        throw new Error(`${UPSTREAM} did not publish ${tag} within ${waitSeconds}s, so no release was created (${error.message})`)
      }
    }
    await sleep(pollSeconds * 1000)
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'wait-seconds': { type: 'string' },
      'poll-seconds': { type: 'string' },
    },
  })
  const [tag, repo] = positionals
  const waitSeconds = Number(values['wait-seconds'])
  const pollSeconds = Number(values['poll-seconds'])
  if (positionals.length !== 2 || !/^v\S+$/.test(tag) || !repo.includes('/') || !(waitSeconds >= 0) || !(pollSeconds > 0)) {
    throw new Error('usage: mirror-release.mjs <tag> <owner/repo> --wait-seconds <n> --poll-seconds <n>')
  }

  if (await hasRelease(repo, tag)) {
    console.log(`${repo} already has a release for ${tag}; leaving it unchanged.`)
    return
  }
  const notes = await waitForUpstreamNotes(tag, waitSeconds, pollSeconds)
  const upstreamLatest = (await gh('api', `repos/${UPSTREAM}/releases/latest`, '--jq', '.tag_name')).trim()
  const body = `[Download installers / 下载安装包](https://github.com/${UPSTREAM}/releases/tag/${tag})\n\n${notes}`
  try {
    await gh('release', 'create', tag, '--repo', repo, '--verify-tag', '--title', `Cumora ${tag}`, '--notes', body, `--latest=${upstreamLatest === tag}`)
  } catch (error) {
    if (!(await hasRelease(repo, tag))) throw error
    console.log(`${repo} got a release for ${tag} from another run; leaving it unchanged.`)
    return
  }
  console.log(`Created the ${tag} release in ${repo}.`)
}

main().catch((error) => {
  console.log(`::error::${error.message.replaceAll('\n', ' ')}`)
  process.exitCode = 1
})
