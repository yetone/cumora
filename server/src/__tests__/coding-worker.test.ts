import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  CODING_OUTPUT_MAX_CHARS, codingKeyFromRepoUrl, type CodingWork, type CodingWorkProgress, type CodingWorkResult,
} from '../../../shared/coding.js'
import {
  checkCodingBranch, codingProjectBinding, codingRepoCachePath, codingRepoUrlBinding,
  createCodingProgressReporter, createCodingWorker, gcCodingRepoCache, parseGithubRepoFromRemote,
  readCodingProjects, runCodingProjectCli, runCodingWork, sanitizeCodingCommand,
  sanitizeCodingTelemetryText, verifyCodingGitFile, type LocalCodingProject,
} from '../agents/computer/coding-worker.js'
import {
  claudeCodingFlags, claudeSecureFlags, codexCodingExecArgs, codexSecureConfigOverrides,
  CodingTurnAbortedError, CodingTurnError, createCodingStreamParserState, parseCodingStreamLine,
  runCodingWorktreeTurn, type CodingWorktreeTurnInput,
} from '../agents/computer/engine.js'
import {
  deleteStoredGithubAuth, githubGitAuthOverlay, parseHostGhAuthStatus, probeGithubAuthStatus,
  readStoredGithubAuth, runGithubDeviceLogin, sanitizeGithubErrorText, saveGithubPatLogin,
} from '../agents/computer/github-auth.js'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const fixture = async (t: { after(fn: () => Promise<void>): void }) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cumora-coding-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('coding registry requires unique named repositories in an owned, regular 0600 file and reclaims stale locks', async (t) => {
  const root = await fixture(t)
  const path = join(root, 'coding-projects.json')
  assert.deepEqual(await readCodingProjects(path), [])
  const project = { key: 'demo', label: 'Demo', path: root, base: 'main', remote: 'origin', remoteDigest: 'a'.repeat(64) }
  const save = (projects: unknown) => writeFile(path, JSON.stringify({ version: 1, projects }), { mode: 0o600 })
  await save([project])
  assert.deepEqual(await readCodingProjects(path), [project])
  await save([project, project])
  await assert.rejects(readCodingProjects(path), /invalid coding project/)
  await save([{ ...project, remote: '--bad' }])
  await assert.rejects(readCodingProjects(path), /repository, base branch or remote/)
  await save([project])
  await chmod(path, 0o644)
  await assert.rejects(readCodingProjects(path), /mode 0600/)
  const link = join(root, 'link.json')
  await symlink(path, link)
  await assert.rejects(readCodingProjects(link), /regular file/)

  // Stale lock with a dead PID must be reclaimed cleanly by `project remove`.
  await chmod(path, 0o600)
  await writeFile(`${path}.lock`, JSON.stringify({ pid: 999_999_999, at: Date.now() - 120_000 }), { mode: 0o600 })
  await runCodingProjectCli(['remove', 'demo'], path)
  assert.deepEqual(await readCodingProjects(path), [])
})

test('trusted commands reject a changed worktree marker, even a symlink to matching content', async (t) => {
  const root = await fixture(t)
  const admin = join(root, 'admin')
  await mkdir(admin)
  const dotGit = join(root, '.git')
  const expected = `gitdir: ${admin}\n`
  await writeFile(dotGit, expected)
  await verifyCodingGitFile(root, admin)
  await writeFile(dotGit, expected.trimEnd())
  await assert.rejects(verifyCodingGitFile(root, admin), /\.git has changed/)
  await rm(dotGit)
  const convincing = join(root, 'marker')
  await writeFile(convincing, expected)
  await symlink(convincing, dotGit)
  await assert.rejects(verifyCodingGitFile(root, admin), /\.git has changed/)
})

test('coding flags keep repository metadata read-only, scrub lowercase/uppercase secrets, and isolate Codex HOME', () => {
  const sandbox = {
    worktree: '/repo/worktree',
    repoGitDir: '/repo/base/.git',
    workerTmp: '/tmp/coding-worker',
    env: {
      PATH: '/usr/bin:/bin',
      CUMORA_BYOA_ALLOW_UNSANDBOXED: '1',
      PRIVATE_TEST_VALUE: 'fixture',
      lc_ctype: 'en_US.UTF-8',
      custom_lower_secret: 'hidden',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
    },
  }
  const claude = claudeCodingFlags(sandbox)
  const settings = JSON.parse(claude[claude.indexOf('--settings') + 1])
  assert.ok(claude.includes('--restricted'))
  assert.ok(claude.includes('--strict-mcp-config'))
  assert.ok(settings.sandbox.failIfUnavailable)
  assert.deepEqual(settings.sandbox.filesystem.allowWrite, [sandbox.worktree, sandbox.workerTmp])
  assert.deepEqual(settings.sandbox.filesystem.denyWrite, [sandbox.repoGitDir, '/repo/worktree/.git'])
  assert.ok(settings.sandbox.filesystem.allowRead.includes(sandbox.repoGitDir))
  assert.ok(settings.permissions.deny.includes('Edit(//repo/worktree/.git)'))
  assert.ok(settings.sandbox.credentials.envVars.some((v: { name: string }) => v.name === 'PRIVATE_TEST_VALUE'))
  assert.ok(settings.sandbox.credentials.envVars.some((v: { name: string }) => v.name === 'custom_lower_secret'))
  assert.ok(!settings.sandbox.credentials.envVars.some((v: { name: string }) => v.name === 'lc_ctype'))
  for (const gitVar of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_OPTIONAL_LOCKS', 'GIT_TERMINAL_PROMPT']) {
    assert.ok(!settings.sandbox.credentials.envVars.some((v: { name: string }) => v.name === gitVar), `${gitVar} must stay allowed in Claude coding turns`)
  }

  const codex = codexCodingExecArgs(sandbox, {
    resumeId: 'resume-fixture',
    providerArgs: ['-c', 'model_provider="custom"'],
    model: 'gpt-5-codex',
  })
  assert.equal(codex[0], '--strict-config')
  assert.equal(codex[1], '-c')
  assert.equal(codex[2], 'model_provider="custom"')
  assert.ok(codex.includes('approval_policy="never"'))
  assert.ok(codex.includes('web_search="disabled"'))
  assert.ok(codex.includes('mcp_servers={}'))
  assert.ok(codex.includes('features.hooks=false'))
  assert.ok(codex.includes('projects={"/repo/worktree"={trust_level="untrusted"}}'))
  assert.ok(codex.includes('shell_environment_policy.inherit="none"'))
  const envSet = codex.find((arg) => arg.startsWith('shell_environment_policy.set='))
  assert.ok(envSet)
  assert.ok(envSet.includes('HOME="/tmp/coding-worker/home"'))
  assert.ok(!envSet.includes('HOME="/repo/worktree"'))
  const files = codex.find((arg) => arg.startsWith('permissions.cumora.filesystem='))
  assert.ok(files)
  assert.ok(files.includes('"/repo/base/.git"="read"'))
  assert.ok(files.includes('":workspace_roots"={"."="write"}'))
  assert.ok(files.includes('"/tmp/coding-worker"="write"'))
  assert.deepEqual(codex.slice(-9), ['exec', '--ignore-user-config', '--ignore-rules', '--json', '--model', 'gpt-5-codex', 'resume', 'resume-fixture', '-'])
  assert.ok(!codex.join(' ').includes('PRIVATE_TEST_VALUE'))
})

test('parseGithubRepoFromRemote accepts https, git@, and ssh:// while rejecting path traversal or non-github hosts', () => {
  assert.equal(parseGithubRepoFromRemote('https://github.com/org/repo.git'), 'org/repo')
  assert.equal(parseGithubRepoFromRemote('https://user@github.com/org/repo'), 'org/repo')
  assert.equal(parseGithubRepoFromRemote('git@github.com:org/repo.git'), 'org/repo')
  assert.equal(parseGithubRepoFromRemote('ssh://git@github.com/org/repo.git'), 'org/repo')
  assert.equal(parseGithubRepoFromRemote('https://gitlab.com/org/repo.git'), null)
  assert.equal(parseGithubRepoFromRemote('https://github.com/org/repo..evil.git'), null)
  assert.equal(parseGithubRepoFromRemote('https://github.com/-bad/repo.git'), null)
})

test('real Git worktree commits without global identity, pins SHA, deletes remote branch, and force-cleans dirty/missing worktrees', async (t) => {
  const root = await fixture(t)
  const repo = join(root, 'primary')
  const remote = join(root, 'remote.git')
  const worktrees = join(root, 'worktrees')
  git(root, 'init', '-b', 'main', repo)
  git(root, 'init', '--bare', remote)
  git(repo, 'config', 'user.name', 'Cumora Test')
  git(repo, 'config', 'user.email', 'cumora-test@example.invalid')
  git(repo, 'remote', 'add', 'origin', remote)
  await writeFile(join(repo, 'README'), 'base\n')
  git(repo, 'add', 'README')
  git(repo, 'commit', '-m', 'base')

  const project: LocalCodingProject = {
    key: 'demo', label: 'Demo', path: repo, base: 'main', remote: 'origin',
    remoteDigest: createHash('sha256').update(remote).digest('hex'),
  }
  await assert.rejects(checkCodingBranch(join(repo, '.git'), repo, '-main'), /invalid coding branch/)
  await assert.rejects(checkCodingBranch(join(repo, '.git'), repo, 'nested/../main'), /check-ref-format failed/)
  await checkCodingBranch(join(repo, '.git'), repo, 'valid/branch')

  const id = randomUUID()
  const branch = `cumora/${id}`
  const work: CodingWork = {
    id: randomUUID(), sessionId: id, projectKey: project.key, projectBinding: codingProjectBinding(project),
    engine: 'codex', branch, title: 'Test coding', resumeId: null, operation: { kind: 'launch', prompt: 'Edit README' },
  }
  const signal = new AbortController().signal
  const result = await runCodingWork(work, project, signal, worktrees, async (args) => {
    assert.equal(args.repoGitDir, join(repo, '.git'))
    await writeFile(join(args.worktree, 'README'), 'changed by coding turn\n')
    return { resumeId: 'test-engine-session', detail: 'Changed README' }
  })
  assert.ok(result.headSha)
  assert.equal(await readFile(join(repo, 'README'), 'utf8'), 'base\n')
  const baseSha = git(repo, 'rev-parse', 'HEAD')
  assert.notEqual(baseSha, result.headSha)

  await assert.rejects(
    runCodingWork({ ...work, operation: { kind: 'push', approvedHeadSha: baseSha } }, project, signal, worktrees),
    /approved SHA/,
  )
  assert.equal(git(remote, 'for-each-ref', 'refs/heads'), '')

  const push: CodingWork = { ...work, operation: { kind: 'push', approvedHeadSha: result.headSha } }
  assert.equal((await runCodingWork(push, project, signal, worktrees)).ok, true)
  assert.equal(git(remote, 'rev-parse', `refs/heads/${branch}`), result.headSha)
  assert.equal(git(remote, 'show', `${result.headSha}:README`), 'changed by coding turn')

  const deleteBranch: CodingWork = { ...push, operation: { kind: 'delete_branch', approvedHeadSha: result.headSha } }
  await assert.rejects(runCodingWork({ ...deleteBranch, branch: 'main' }, project, signal, worktrees), /worktree identity/)
  await runCodingWork(deleteBranch, project, signal, worktrees)
  assert.equal(git(remote, 'for-each-ref', 'refs/heads'), '')

  // Leave an uncommitted dirty file in the worktree (simulating a failed turn) and verify cleanup still succeeds
  // and deletes both the worktree directory and the local session branch.
  await writeFile(join(worktrees, id, 'dirty-untracked.tmp'), 'leftover\n')
  assert.equal((await runCodingWork({ ...work, operation: { kind: 'cleanup' } }, project, signal, worktrees)).ok, true)
  await assert.rejects(lstat(join(worktrees, id)), { code: 'ENOENT' })
  assert.equal(git(repo, 'branch', '--list', branch), '')

  // Cleanup on an already-missing worktree (e.g. failed launch before `worktree add`) must also succeed cleanly.
  assert.equal((await runCodingWork({ ...work, operation: { kind: 'cleanup' } }, project, signal, worktrees)).ok, true)
})

test('createCodingWorker drops terminal 4xx report errors instead of permanently deadlocking', async (t) => {
  const root = await fixture(t)
  const projectsFile = join(root, 'coding-projects.json')
  const project = { key: 'demo', label: 'Demo', path: root, base: 'main', remote: 'origin', remoteDigest: 'a'.repeat(64) }
  await writeFile(projectsFile, JSON.stringify({ version: 1, projects: [project] }), { mode: 0o600 })

  let claims = 0
  let reports = 0
  const worker = createCodingWorker(async (path) => {
    if (path === '/api/computers/me/coding/claim') {
      claims++
      if (claims === 1) {
        return {
          work: {
            id: 'job-1', sessionId: 'not-a-uuid', projectKey: 'demo', projectBinding: 'bad',
            engine: 'codex', branch: 'cumora/bad', title: 'Bad', resumeId: null, operation: { kind: 'cleanup' },
          },
        } as never
      }
      return { work: null } as never
    }
    reports++
    throw Object.assign(new Error('HTTP 404 coding work not found'), { status: 404 })
  }, projectsFile)

  worker.pull()
  await new Promise((r) => setTimeout(r, 80))
  await worker.stop()
  assert.equal(reports, 1)
  assert.ok(claims >= 2, 'worker must recover from 404 report and continue claiming subsequent jobs')
})

test('computer internet-access override opens outbound network and WebFetch/WebSearch while keeping filesystem and credential sandboxes enforced', () => {
  const env = {
    PATH: '/usr/bin',
    SECRET_TOKEN: 'shh',
    CUMORA_AGENT_MCP_SHIM: '/tmp/cumora-mcp',
    CUMORA_AGENT_IPC_DIR: '/tmp/ipc',
  }
  const chatOff = claudeSecureFlags('/tmp/agent-home', env, false, false)
  const chatOn = claudeSecureFlags('/tmp/agent-home', env, false, true)
  const chatOffSettings = JSON.parse(chatOff[chatOff.indexOf('--settings') + 1])
  const chatOnSettings = JSON.parse(chatOn[chatOn.indexOf('--settings') + 1])
  assert.deepEqual(chatOffSettings.sandbox.network, { allowedDomains: [], strictAllowlist: true })
  assert.deepEqual(chatOnSettings.sandbox.network, { allowedDomains: ['*'], strictAllowlist: false })
  assert.equal(chatOnSettings.sandbox.enabled, true)
  assert.equal(chatOnSettings.sandbox.allowUnsandboxedCommands, false)
  assert.ok(chatOnSettings.sandbox.credentials.envVars.some((e: { name: string }) => e.name === 'SECRET_TOKEN'))
  assert.ok(chatOnSettings.permissions.allow.includes('WebFetch'))
  assert.ok(chatOnSettings.permissions.allow.includes('WebSearch'))
  assert.equal(chatOn[chatOn.indexOf('--disallowedTools') + 1], 'PowerShell')

  const codexChatOff = codexSecureConfigOverrides({ home: '/tmp/agent-home', env }, false, false)
  const codexChatOn = codexSecureConfigOverrides({ home: '/tmp/agent-home', env }, false, true)
  const codexReadOnly = codexSecureConfigOverrides({ home: '/tmp/agent-home', env }, true, true)
  assert.ok(codexChatOff.includes('permissions.cumora.network.enabled=false'))
  assert.ok(codexChatOff.includes('web_search="disabled"'))
  assert.ok(codexChatOn.includes('permissions.cumora.network.enabled=true'))
  assert.ok(codexChatOn.includes('web_search="live"'))
  assert.ok(codexChatOn.includes('shell_environment_policy.inherit="none"'))
  assert.ok(codexReadOnly.includes('permissions.cumora.network.enabled=false'), 'read-only probes stay offline')

  const codingClaudeOn = claudeCodingFlags({ worktree: '/tmp/wt', repoGitDir: '/tmp/repo.git', workerTmp: '/tmp/tmp', env, allowNetwork: true })
  assert.equal(codingClaudeOn[codingClaudeOn.indexOf('--disallowedTools') + 1], 'PowerShell')
  assert.match(codingClaudeOn[codingClaudeOn.indexOf('--tools') + 1], /WebFetch,WebSearch/)

  const codingCodexOn = codexCodingExecArgs({ worktree: '/tmp/wt', repoGitDir: '/tmp/repo.git', workerTmp: '/tmp/tmp', env, allowNetwork: true })
  assert.ok(codingCodexOn.includes('web_search="live"'))
})

test('codingRepoCachePath maps canonical HTTPS URLs to lowercase ghq-style bare paths', () => {
  assert.equal(
    codingRepoCachePath('/cache', 'https://github.com/kargnas/skills'),
    '/cache/github.com/kargnas/skills.git',
  )
  assert.equal(
    codingRepoCachePath('/cache', 'https://gitlab.com/Org/Sub/Repo'),
    '/cache/gitlab.com/org/sub/repo.git',
  )
  assert.equal(
    codingRepoCachePath('/cache', 'https://git.example.com:8443/Team/App'),
    '/cache/git.example.com_8443/team/app.git',
  )
  assert.throws(() => codingRepoCachePath('/cache', 'https://GitHub.com/Kargnas/Skills'), /invalid coding repository URL/)
  assert.throws(() => codingRepoCachePath('/cache', 'file:///tmp/repo'), /invalid coding repository URL/)
})

test('URL coding sessions share a ghq bare cache with incremental fetch, isolate worktrees, retain cache on cleanup, and follow default branch renames', async (t) => {
  const root = await fixture(t)
  const upstream = join(root, 'upstream.git')
  const seed = join(root, 'seed')
  const reposDir = join(root, 'coding-repos')
  const worktreesDir = join(root, 'coding-worktrees')
  await mkdir(upstream, { recursive: true })
  await mkdir(seed, { recursive: true })
  git(upstream, 'init', '--bare', '-b', 'main')
  git(seed, 'init', '-b', 'main')
  await writeFile(join(seed, 'README.md'), 'v1\n')
  git(seed, 'add', 'README.md')
  git(seed, '-c', 'user.name=Test', '-c', 'user.email=t@test', 'commit', '-m', 'c1')
  git(seed, 'remote', 'add', 'origin', upstream)
  git(seed, 'push', 'origin', 'main')

  const repoUrl = 'https://github.com/kargnas/skills'
  const expectedBare = join(reposDir, 'github.com', 'kargnas', 'skills.git')
  const makeWork = (sessionId: string, operation: CodingWork['operation'], resumeId: string | null = null): CodingWork => ({
    id: randomUUID(),
    sessionId,
    projectKey: codingKeyFromRepoUrl(repoUrl),
    projectBinding: codingRepoUrlBinding(repoUrl),
    repoUrl,
    engine: 'codex',
    branch: `cumora/${sessionId}`,
    title: 'Skills work',
    resumeId,
    operation,
  })
  const signal = new AbortController().signal
  const remoteResolver = () => upstream

  // 1. First session clones the bare cache into <reposDir>/github.com/kargnas/skills.git and creates a linked worktree.
  const id1 = randomUUID()
  const launch1 = await runCodingWork(
    makeWork(id1, { kind: 'launch', prompt: 'Edit v1' }),
    null, signal, worktreesDir,
    async (args) => {
      assert.equal(args.repoGitDir, expectedBare)
      assert.equal(args.worktree, join(worktreesDir, id1))
      assert.equal(await readFile(join(args.worktree, 'README.md'), 'utf8'), 'v1\n')
      await writeFile(join(args.worktree, 'README.md'), 's1-edit\n')
      return { resumeId: 'sess-1', detail: 'Edited in s1' }
    },
    join(root, 'providers.json'),
    reposDir,
    remoteResolver,
  )
  assert.equal(launch1.ok, true)
  assert.ok(launch1.headSha)
  const bareStat1 = await lstat(expectedBare)
  assert.ok(bareStat1.isDirectory())

  // Follow-up send updates s1 and commits a new SHA.
  const send1 = await runCodingWork(
    makeWork(id1, { kind: 'send', prompt: 'Second edit' }, launch1.resumeId ?? null),
    null, signal, worktreesDir,
    async (args) => {
      await writeFile(join(args.worktree, 'README.md'), 's1-edit-2\n')
      return { resumeId: 'sess-1b', detail: 'Second edit' }
    },
    join(root, 'providers.json'),
    reposDir,
    remoteResolver,
  )
  assert.equal(send1.ok, true)
  assert.ok(send1.headSha)
  assert.notEqual(send1.headSha, launch1.headSha)

  // 2. Push a new upstream commit while s1 is still active, then launch s2 for the SAME URL.
  await writeFile(join(seed, 'README.md'), 'v2\n')
  git(seed, 'add', 'README.md')
  git(seed, '-c', 'user.name=Test', '-c', 'user.email=t@test', 'commit', '-m', 'c2')
  git(seed, 'push', 'origin', 'main')

  const id2 = randomUUID()
  const launch2 = await runCodingWork(
    makeWork(id2, { kind: 'launch', prompt: 'Edit v2' }),
    null, signal, worktreesDir,
    async (args) => {
      assert.equal(args.repoGitDir, expectedBare)
      assert.equal(await readFile(join(args.worktree, 'README.md'), 'utf8'), 'v2\n', 'incremental fetch must bring latest upstream commit')
      await writeFile(join(args.worktree, 'NOTES.md'), 'from s2\n')
      return { resumeId: 'sess-2', detail: 'Edited in s2' }
    },
    join(root, 'providers.json'),
    reposDir,
    remoteResolver,
  )
  assert.equal(launch2.ok, true)
  assert.ok(launch2.headSha)
  const bareStat2 = await lstat(expectedBare)
  assert.equal(bareStat2.ino, bareStat1.ino, 'second launch must reuse the existing bare repo directory via fetch')

  // 3. Both concurrent sessions can push their approved SHAs and delete remote branches cleanly.
  assert.equal((await runCodingWork(
    makeWork(id1, { kind: 'push', approvedHeadSha: send1.headSha }),
    null, signal, worktreesDir, undefined, join(root, 'providers.json'), reposDir, remoteResolver,
  )).ok, true)
  assert.equal(git(upstream, 'rev-parse', `refs/heads/cumora/${id1}`), send1.headSha)
  assert.equal((await runCodingWork(
    makeWork(id1, { kind: 'delete_branch', approvedHeadSha: send1.headSha }),
    null, signal, worktreesDir, undefined, join(root, 'providers.json'), reposDir, remoteResolver,
  )).ok, true)
  assert.equal(git(upstream, 'branch', '--list', `cumora/${id1}`), '')

  // 4. Cleanup deletes worktrees and local session branches immediately while RETAINING the shared bare cache.
  for (const sid of [id1, id2]) {
    const cleaned = await runCodingWork(
      makeWork(sid, { kind: 'cleanup' }),
      null, signal, worktreesDir, undefined, join(root, 'providers.json'), reposDir, remoteResolver,
    )
    assert.equal(cleaned.ok, true)
    await assert.rejects(lstat(join(worktreesDir, sid)), { code: 'ENOENT' })
    assert.equal(git(expectedBare, 'branch', '--list', `cumora/${sid}`), '')
  }
  assert.ok((await lstat(expectedBare)).isDirectory(), 'bare repository cache must stay for future sessions')

  // 5. Remote default branch rename (`main` -> `trunk`) is picked up on the next cached launch.
  git(seed, 'checkout', '-b', 'trunk')
  await writeFile(join(seed, 'README.md'), 'v3-trunk\n')
  git(seed, 'add', 'README.md')
  git(seed, '-c', 'user.name=Test', '-c', 'user.email=t@test', 'commit', '-m', 'c3')
  git(seed, 'push', 'origin', 'trunk')
  git(upstream, 'symbolic-ref', 'HEAD', 'refs/heads/trunk')

  const id3 = randomUUID()
  const launch3 = await runCodingWork(
    makeWork(id3, { kind: 'launch', prompt: 'Check trunk' }),
    null, signal, worktreesDir,
    async (args) => {
      assert.equal(await readFile(join(args.worktree, 'README.md'), 'utf8'), 'v3-trunk\n')
      return { resumeId: 'sess-3', detail: 'Saw trunk' }
    },
    join(root, 'providers.json'),
    reposDir,
    remoteResolver,
  )
  assert.equal(launch3.ok, true)
  const sessionMeta3 = JSON.parse(await readFile(join(expectedBare, 'worktrees', id3, 'cumora-session.json'), 'utf8')) as { base: string }
  assert.equal(sessionMeta3.base, 'trunk')
  await runCodingWork(
    makeWork(id3, { kind: 'cleanup' }),
    null, signal, worktreesDir, undefined, join(root, 'providers.json'), reposDir, remoteResolver,
  )

  // 6. A failed initial clone removes its temporary directory and leaves no broken `.git` directory.
  const badUrl = 'https://github.com/kargnas/missing-repo'
  const failId = randomUUID()
  await assert.rejects(
    runCodingWork(
      {
        id: randomUUID(), sessionId: failId,
        projectKey: codingKeyFromRepoUrl(badUrl), projectBinding: codingRepoUrlBinding(badUrl),
        repoUrl: badUrl, engine: 'codex', branch: `cumora/${failId}`, title: 'Fail', resumeId: null,
        operation: { kind: 'launch', prompt: 'Fail' },
      },
      null, signal, worktreesDir, undefined, join(root, 'providers.json'), reposDir,
      () => join(root, 'does-not-exist.git'),
    ),
    /git clone failed/,
  )
  const kargnasEntries = await readdir(join(reposDir, 'github.com', 'kargnas'))
  assert.deepEqual(kargnasEntries, ['skills.git'])
})

test('gcCodingRepoCache enforces 7-day TTL, 2 GB LRU cap, active worktree protection, orphan worktree pruning, and stale tmp cleanup', async (t) => {
  const root = await fixture(t)
  const reposDir = join(root, 'coding-repos')
  const worktreesDir = join(root, 'coding-worktrees')
  await mkdir(reposDir, { recursive: true, mode: 0o700 })
  await mkdir(worktreesDir, { recursive: true, mode: 0o700 })

  const seed = join(root, 'seed')
  await mkdir(seed, { recursive: true })
  git(seed, 'init', '-b', 'main')
  await writeFile(join(seed, 'README.md'), 'hello\n')
  git(seed, 'add', 'README.md')
  git(seed, '-c', 'user.name=Test', '-c', 'user.email=t@test', 'commit', '-m', 'init')

  const makeCachedRepo = async (owner: string, name: string, lastUsedAt: number, padBytes: number) => {
    const parent = join(reposDir, 'github.com', owner)
    const bare = join(parent, `${name}.git`)
    await mkdir(parent, { recursive: true, mode: 0o700 })
    git(parent, 'clone', '--bare', '--no-local', '--', seed, bare)
    await chmod(bare, 0o700)
    await writeFile(
      join(bare, 'cumora-cache.json'),
      JSON.stringify({ version: 1, repoUrl: `https://github.com/${owner}/${name}`, lastUsedAt }),
      { mode: 0o600 },
    )
    if (padBytes > 0) {
      await writeFile(join(bare, 'objects', 'pad.bin'), Buffer.alloc(padBytes, 0x61))
    }
    return bare
  }

  const now = Date.now()
  const DAY = 24 * 3600_000

  // 1. Old unused repo (> 7d) in its own owner dir -> should be TTL-evicted AND its empty owner dir pruned.
  const oldUnused = await makeCachedRepo('old-owner', 'stale', now - 8 * DAY, 1024)
  // 2. Old repo (> 7d) with a LIVE linked worktree -> must be protected even when over TTL and size cap.
  const oldActive = await makeCachedRepo('active-owner', 'live', now - 10 * DAY, 4096)
  const liveWt = join(worktreesDir, randomUUID())
  git(reposDir, `--git-dir=${oldActive}`, 'worktree', 'add', '-b', 'cumora/live', liveWt, 'refs/heads/main')
  // 3. Old repo (> 7d) whose linked worktree was deleted externally -> GC must prune the dead worktree ref and evict the bare repo.
  const oldOrphanWt = await makeCachedRepo('orphan-owner', 'abandoned', now - 9 * DAY, 1024)
  const deadWt = join(worktreesDir, randomUUID())
  git(reposDir, `--git-dir=${oldOrphanWt}`, 'worktree', 'add', '-b', 'cumora/dead', deadWt, 'refs/heads/main')
  await rm(deadWt, { recursive: true, force: true })
  // 4. Three fresh repos used at different times for LRU size-cap verification.
  const freshOldest = await makeCachedRepo('team', 'lru-oldest', now - 3 * DAY, 200_000)
  const freshMiddle = await makeCachedRepo('team', 'lru-middle', now - 2 * DAY, 200_000)
  const freshNewest = await makeCachedRepo('team', 'lru-newest', now - 1 * DAY, 200_000)
  // 5. In-flight active repo (no worktree yet, listed in activeRepoDirs) -> must be protected.
  const inFlight = await makeCachedRepo('team', 'inflight', now - 10 * DAY, 1024)
  // 6. Stale and fresh `.git.tmp-*` directories.
  const staleTmp = join(reposDir, 'github.com', 'tmp-owner', 'aborted.git.tmp-deadbeef')
  const freshTmp = join(reposDir, 'github.com', 'team', 'cloning.git.tmp-cafebabe')
  await mkdir(staleTmp, { recursive: true, mode: 0o700 })
  await mkdir(freshTmp, { recursive: true, mode: 0o700 })
  const twoHoursAgo = new Date(now - 2 * 3600_000)
  await utimes(staleTmp, twoHoursAgo, twoHoursAgo)

  // Cap at 350 KB so oldActive + inFlight + freshNewest (~280 KB) fit, while
  // freshOldest and freshMiddle (200 KB each) must be evicted in LRU order.
  const res = await gcCodingRepoCache(reposDir, {
    activeRepoDirs: new Set([inFlight]),
    maxAgeMs: 7 * DAY,
    maxBytes: 350_000,
    staleTmpMs: 3600_000,
    now,
  })

  assert.deepEqual(res.removedByTtl.sort(), [oldOrphanWt, oldUnused].sort())
  assert.deepEqual(res.removedBySize, [freshOldest, freshMiddle])
  assert.deepEqual(res.removedStaleTmp, [staleTmp])
  assert.ok(res.keptBytes <= 350_000)

  // Verify empty parent directories were pruned for evicted owners.
  await assert.rejects(lstat(join(reposDir, 'github.com', 'old-owner')), { code: 'ENOENT' })
  await assert.rejects(lstat(join(reposDir, 'github.com', 'orphan-owner')), { code: 'ENOENT' })
  await assert.rejects(lstat(join(reposDir, 'github.com', 'tmp-owner')), { code: 'ENOENT' })
  // Verify protected & newest repos + fresh tmp remain intact.
  assert.ok((await lstat(oldActive)).isDirectory())
  assert.ok((await lstat(inFlight)).isDirectory())
  assert.ok((await lstat(freshNewest)).isDirectory())
  assert.ok((await lstat(freshTmp)).isDirectory())
})

test('GitHub Device Flow, PAT storage, host gh status parsing, and token redaction work end-to-end', async (t) => {
  const root = await fixture(t)
  const authFile = join(root, 'coding-github.json')

  // 1. Parse real host `gh auth status` output where active account is invalid and secondary is valid.
  const invalidHostOut = [
    'github.com',
    '  X Failed to log in to github.com account kargnas (default)',
    '  - Active account: true',
    '  - The token in default is invalid.',
    '',
    '  ✓ Logged in to github.com account opgg-ai-devops (/Users/kargnas/.config/gh/hosts.yml)',
    '  - Active account: false',
  ].join('\n')
  const parsedInvalid = parseHostGhAuthStatus(invalidHostOut)
  assert.equal(parsedInvalid.state, 'invalid')
  assert.equal(parsedInvalid.login, 'kargnas')
  assert.equal(parsedInvalid.source, 'host_gh')
  assert.match(parsedInvalid.error ?? '', /invalid/i)

  const validHostOut = [
    'github.com',
    '  ✓ Logged in to github.com account opgg-ai-devops (/Users/kargnas/.config/gh/hosts.yml)',
    '  - Active account: true',
  ].join('\n')
  const parsedValid = parseHostGhAuthStatus(validHostOut)
  assert.equal(parsedValid.state, 'connected')
  assert.equal(parsedValid.login, 'opgg-ai-devops')
  assert.equal(parsedValid.source, 'host_gh')

  // 2. Device Flow handles authorization_pending -> slow_down -> access_token -> verify -> 0600 file.
  let pollCount = 0
  const receivedCodes: string[] = []
  const sleepIntervals: number[] = []
  const mockFetch: typeof fetch = async (url, init) => {
    const u = String(url)
    if (u === 'https://github.com/login/device/code') {
      return Response.json({
        device_code: 'dev-code-1',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 600,
        interval: 2,
      })
    }
    if (u === 'https://github.com/login/oauth/access_token') {
      pollCount++
      if (pollCount === 1) return Response.json({ error: 'authorization_pending' })
      if (pollCount === 2) return Response.json({ error: 'slow_down', interval: 7 })
      return Response.json({ access_token: 'gho_testDeviceTokenSecret123456' })
    }
    if (u === 'https://api.github.com/user') {
      const auth = new Headers(init?.headers).get('authorization')
      if (auth === 'Bearer gho_testDeviceTokenSecret123456') return Response.json({ login: 'octocat' })
      if (auth === 'Bearer github_pat_validTestPat987654') return Response.json({ login: 'opgg-ai-devops' })
      return new Response('Unauthorized', { status: 401 })
    }
    throw new Error(`unexpected fetch URL: ${u}`)
  }

  const deviceRes = await runGithubDeviceLogin({
    filePath: authFile,
    fetchFn: mockFetch,
    sleepFn: async (ms) => { sleepIntervals.push(ms) },
    onCode: ({ userCode, verificationUri }) => {
      assert.equal(verificationUri, 'https://github.com/login/device')
      receivedCodes.push(userCode)
    },
  })
  assert.equal(deviceRes.login, 'octocat')
  assert.deepEqual(receivedCodes, ['ABCD-1234'])
  assert.deepEqual(sleepIntervals, [2000, 2000, 7000])
  const storedDevice = await readStoredGithubAuth(authFile)
  assert.equal(storedDevice?.method, 'device')
  assert.equal(storedDevice?.login, 'octocat')
  assert.equal((await lstat(authFile)).mode & 0o777, 0o600)

  const probedDevice = await probeGithubAuthStatus({ force: true, filePath: authFile, fetchFn: mockFetch })
  assert.equal(probedDevice.state, 'connected')
  assert.equal(probedDevice.login, 'octocat')
  assert.equal(probedDevice.source, 'device')

  // 3. PAT save validates token, rejects bad tokens without overwriting, and overwrites on success.
  await assert.rejects(
    saveGithubPatLogin('ghp_invalidToken000000', { filePath: authFile, fetchFn: mockFetch }),
    /HTTP 401/,
  )
  assert.equal((await readStoredGithubAuth(authFile))?.login, 'octocat', 'rejected PAT must not clobber existing auth')

  const patRes = await saveGithubPatLogin('github_pat_validTestPat987654', { filePath: authFile, fetchFn: mockFetch })
  assert.equal(patRes.login, 'opgg-ai-devops')
  assert.equal((await readStoredGithubAuth(authFile))?.method, 'pat')

  // 4. Rejects insecure permissions or symlinks, and cleans up on delete.
  await chmod(authFile, 0o644)
  await assert.rejects(readStoredGithubAuth(authFile), /mode 0600/)
  await chmod(authFile, 0o600)
  const link = join(root, 'link-gh.json')
  await symlink(authFile, link)
  await assert.rejects(readStoredGithubAuth(link), /regular file/)
  await deleteStoredGithubAuth(authFile)
  assert.equal(await readStoredGithubAuth(authFile), null)

  // 5. Credential helper overlay supplies token only via env (never argv) and sanitizer redacts tokens.
  const overlay = githubGitAuthOverlay('ghp_superSecretToken123456')
  assert.equal(overlay.env.CUMORA_GH_TOKEN, 'ghp_superSecretToken123456')
  assert.equal(overlay.env.GH_TOKEN, 'ghp_superSecretToken123456')
  assert.ok(!overlay.gitArgs.join(' ').includes('ghp_superSecretToken123456'))
  const redacted = sanitizeGithubErrorText(
    'fatal: https://user:ghp_superSecretToken123456@github.com/a/b failed with github_pat_ABC123xyz',
    ['ghp_superSecretToken123456'],
  )
  assert.ok(!redacted.includes('ghp_superSecretToken123456'))
  assert.ok(!redacted.includes('github_pat_ABC123xyz'))
  assert.match(redacted, /<redacted>/)
})

test('host git push failures include sanitized stderr and live computer capability diagnostics', async (t) => {
  const root = await fixture(t)
  const repo = join(root, 'primary')
  const remote = join(root, 'remote.git')
  const worktrees = join(root, 'worktrees')
  const missingAuthFile = join(root, 'no-github-auth.json')
  git(root, 'init', '-b', 'main', repo)
  git(root, 'init', '--bare', remote)
  git(repo, 'config', 'user.name', 'Cumora Test')
  git(repo, 'config', 'user.email', 'cumora-test@example.invalid')
  git(repo, 'remote', 'add', 'origin', remote)
  await writeFile(join(repo, 'README'), 'base\n')
  git(repo, 'add', 'README')
  git(repo, 'commit', '-m', 'base')

  const project: LocalCodingProject = {
    key: 'demo', label: 'Demo', path: repo, base: 'main', remote: 'origin',
    remoteDigest: createHash('sha256').update(remote).digest('hex'),
  }
  const id = randomUUID()
  const branch = `cumora/${id}`
  const work: CodingWork = {
    id: randomUUID(), sessionId: id, projectKey: project.key, projectBinding: codingProjectBinding(project),
    engine: 'codex', branch, title: 'Test push failure diagnostics', resumeId: null,
    operation: { kind: 'launch', prompt: 'Edit' },
  }
  const signal = new AbortController().signal
  const launched = await runCodingWork(
    work, project, signal, worktrees,
    async (args) => {
      await writeFile(join(args.worktree, 'README'), 'edited\n')
      return { resumeId: 'diag-1', detail: 'Edited' }
    },
    join(root, 'providers.json'),
    join(root, 'repos'),
    (u) => u,
    missingAuthFile,
  )
  assert.ok(launched.headSha)
  // Delete bare remote so `git push` fails with a real git stderr message.
  await rm(remote, { recursive: true, force: true })
  await assert.rejects(
    runCodingWork(
      { ...work, operation: { kind: 'push', approvedHeadSha: launched.headSha } },
      project, signal, worktrees, undefined, join(root, 'providers.json'), join(root, 'repos'), (u) => u, missingAuthFile,
    ),
    (err: Error) => {
      assert.match(err.message, /git push failed \(host daemon, outside coding sandbox\)/)
      assert.match(err.message, /\[computer: internet=(on|off), compatibility_mode=(on|off), coding_turn_sandbox=always_enforced, github_auth=/)
      assert.ok(err instanceof CodingTurnError)
      assert.equal(err.telemetry.exitReason, 'git push failed')
      assert.ok(err.telemetry.stderr && err.telemetry.stderr.length > 0)
      assert.match(err.telemetry.command ?? '', /^git push origin cumora\//)
      return true
    },
  )
})

test('parseCodingStreamLine extracts live commands, incremental outputs, and failures for Claude and Codex streams', () => {
  // Claude stream-json --verbose
  const claudeState = createCodingStreamParserState(null, 'claude')
  parseCodingStreamLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-sess-1' }), claudeState)
  assert.equal(claudeState.resumeId, 'claude-sess-1')
  const bashEvent = parseCodingStreamLine(JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'Running tests now.' },
        { type: 'tool_use', name: 'Bash', input: { command: 'npm test -- --grep auth' } },
      ],
    },
  }), claudeState)
  assert.equal(bashEvent.commandChanged, true)
  assert.equal(claudeState.command, 'npm test -- --grep auth')
  assert.match(claudeState.recentOutput, /Running tests now\./)
  assert.match(claudeState.recentOutput, /\$ npm test -- --grep auth/)

  parseCodingStreamLine(JSON.stringify({
    type: 'user',
    message: {
      content: [
        { type: 'tool_result', content: [{ type: 'text', text: 'PASS tests/auth.test.ts' }], is_error: false },
      ],
    },
  }), claudeState)
  assert.match(claudeState.recentOutput, /PASS tests\/auth\.test\.ts/)

  parseCodingStreamLine(JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'All auth tests passed.' }] },
  }), claudeState)
  parseCodingStreamLine(JSON.stringify({
    type: 'result',
    subtype: 'success',
    session_id: 'claude-sess-1',
    result: 'All auth tests passed.',
  }), claudeState)
  assert.equal(claudeState.finished, true)
  assert.equal(claudeState.detail, 'All auth tests passed.')
  assert.equal(claudeState.recentOutput.match(/All auth tests passed\./g)?.length, 1, 'terminal result must not duplicate preceding assistant text')

  // Codex exec --json
  const codexState = createCodingStreamParserState(null, 'codex exec')
  parseCodingStreamLine(JSON.stringify({ type: 'thread.started', thread_id: 'codex-thread-9' }), codexState)
  assert.equal(codexState.resumeId, 'codex-thread-9')
  parseCodingStreamLine(JSON.stringify({
    type: 'item.started',
    item: { id: 'i1', type: 'command_execution', command: 'pytest -q', aggregated_output: '' },
  }), codexState)
  assert.equal(codexState.command, 'pytest -q')
  parseCodingStreamLine(JSON.stringify({
    type: 'item.updated',
    item: { id: 'i1', type: 'command_execution', command: 'pytest -q', aggregated_output: 'line1\n' },
  }), codexState)
  parseCodingStreamLine(JSON.stringify({
    type: 'item.completed',
    item: { id: 'i1', type: 'command_execution', command: 'pytest -q', aggregated_output: 'line1\nline2\n', exit_code: 1 },
  }), codexState)
  assert.equal(codexState.recentOutput.match(/line1/g)?.length, 1, 'incremental Codex output must not duplicate prior prefix')
  assert.match(codexState.recentOutput, /line2/)
  assert.match(codexState.recentOutput, /\[exit 1\]/)
  parseCodingStreamLine(JSON.stringify({ type: 'turn.failed', error: { message: 'sandbox timed out' } }), codexState)
  assert.equal(codexState.failure, true)
  assert.equal(codexState.turnError, 'sandbox timed out')
})

test('daemon telemetry sanitizer redacts secrets and paths, and progress reporter coalesces and propagates turn failures', async (t) => {
  const root = await fixture(t)
  const sanitized = sanitizeCodingTelemetryText(
    `Bearer secretToken999999 sk-1234567890abcdef1234 ${root}/src/a.ts ${'z'.repeat(CODING_OUTPUT_MAX_CHARS + 50)}END`,
    CODING_OUTPUT_MAX_CHARS,
    root,
    { id: 'p', label: 'P', baseUrl: 'https://proxy.example', model: 'm', fastModel: 'f', auth: { apiKey: 'custom-provider-key-xyz' } },
    'ghp_daemonToken1234567890123456',
  )
  assert.equal(sanitized.length, CODING_OUTPUT_MAX_CHARS)
  assert.ok(sanitized.endsWith('END'))
  assert.ok(!sanitized.includes('secretToken999999'))
  assert.ok(!sanitized.includes('sk-1234567890abcdef1234'))

  const cleanCmd = sanitizeCodingCommand(
    `GH_TOKEN=ghp_daemonToken1234567890123456 API=custom-provider-key-xyz node ${root}/script.js`,
    root,
    { id: 'p', label: 'P', baseUrl: 'https://proxy.example', model: 'm', fastModel: 'f', auth: { apiKey: 'custom-provider-key-xyz' } },
    'ghp_daemonToken1234567890123456',
  )
  assert.ok(!cleanCmd.includes('ghp_daemonToken1234567890123456'))
  assert.ok(!cleanCmd.includes('custom-provider-key-xyz'))
  assert.ok(!cleanCmd.includes(root))
  assert.match(cleanCmd, /<repo>\/script\.js/)

  // Progress reporter sends first update immediately, coalesces rapid updates, and never throws on errors.
  const sent: CodingWorkProgress[] = []
  const reporter = createCodingProgressReporter(async (_path, body) => {
    sent.push(body as CodingWorkProgress)
    if (sent.length === 1) throw new Error('transient network error')
    return { ok: true } as never
  }, 'work-1', { intervalMs: 25, commandMinMs: 10 })
  reporter.push({ command: 'git clone https://github.com/org/repo', lastActivityAt: new Date().toISOString() })
  reporter.push({ command: 'npm test', recentOutput: 'chunk 1', lastActivityAt: new Date().toISOString() })
  reporter.push({ command: 'npm test', recentOutput: 'chunk 2', lastActivityAt: new Date().toISOString() })
  await new Promise((r) => setTimeout(r, 60))
  await reporter.close()
  assert.equal(sent.length, 2)
  assert.equal(sent[0].command, 'git clone https://github.com/org/repo')
  assert.equal(sent[1].recentOutput, 'chunk 2')

  // createCodingWorker forwards live progress and reports sanitized CodingTurnError telemetry on failure.
  const repo = join(root, 'primary')
  const remote = join(root, 'remote.git')
  const worktrees = join(root, 'worktrees')
  const projectsFile = join(root, 'coding-projects.json')
  git(root, 'init', '-b', 'main', repo)
  git(root, 'init', '--bare', remote)
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  git(repo, 'remote', 'add', 'origin', remote)
  await writeFile(join(repo, 'README'), 'hello\n')
  git(repo, 'add', 'README')
  git(repo, 'commit', '-m', 'init')
  const project: LocalCodingProject = {
    key: 'demo', label: 'Demo', path: repo, base: 'main', remote: 'origin',
    remoteDigest: createHash('sha256').update(remote).digest('hex'),
  }
  await writeFile(projectsFile, JSON.stringify({ version: 1, projects: [project] }), { mode: 0o600 })

  const sid = randomUUID()
  let claimedOnce = false
  const progressCalls: CodingWorkProgress[] = []
  let finalResult: CodingWorkResult | null = null
  const worker = createCodingWorker(
    async (path, body) => {
      if (path === '/api/computers/me/coding/claim') {
        if (claimedOnce) return { work: null } as never
        claimedOnce = true
        return {
          work: {
            id: 'job-fail',
            sessionId: sid,
            projectKey: 'demo',
            projectBinding: codingProjectBinding(project),
            engine: 'claude',
            branch: `cumora/${sid}`,
            title: 'Failing session',
            resumeId: null,
            operation: { kind: 'launch', prompt: 'Run tests' },
          },
        } as never
      }
      if (path.endsWith('/progress')) {
        progressCalls.push(body as CodingWorkProgress)
        return { ok: true } as never
      }
      if (path.endsWith('/result')) {
        finalResult = body as CodingWorkResult
        return { ok: true } as never
      }
      throw new Error(`unexpected path ${path}`)
    },
    projectsFile,
    join(root, 'repos'),
    worktrees,
    {
      turn: async (input) => {
        input.onProgress?.({
          command: 'npm test --token sk-secret1234567890abcdef',
          recentOutput: 'FAIL src/app.test.ts',
          stderr: 'Error: ECONNREFUSED',
          lastActivityAt: new Date().toISOString(),
        })
        throw new CodingTurnError('coding engine did not complete successfully (exit 1)', {
          command: 'npm test --token sk-secret1234567890abcdef',
          recentOutput: 'FAIL src/app.test.ts',
          exitReason: 'Exited with code 1',
          stderr: 'Error: ECONNREFUSED with Bearer topSecretToken8888',
          lastActivityAt: new Date().toISOString(),
        })
      },
    },
  )

  worker.pull()
  for (let i = 0; i < 40 && !finalResult; i++) await new Promise((r) => setTimeout(r, 25))
  await worker.stop()

  assert.ok(progressCalls.length >= 1, 'worker must emit at least one progress update')
  assert.ok(finalResult)
  const reported = finalResult as CodingWorkResult
  assert.equal(reported.ok, false)
  assert.equal(reported.exitReason, 'Exited with code 1')
  assert.ok(reported.command?.startsWith('npm test') && !reported.command.includes('sk-secret1234567890abcdef'))
  assert.match(reported.recentOutput ?? '', /FAIL src\/app\.test\.ts/)
  assert.ok(reported.stderr?.includes('ECONNREFUSED') && !reported.stderr.includes('topSecretToken8888'))
})

test('cleanup removes orphaned worktrees even when a pre-registered project was unregistered', async (t) => {
  const root = await fixture(t)
  const worktrees = join(root, 'worktrees')
  const id = randomUUID()
  const wt = join(worktrees, id)
  await mkdir(worktrees, { recursive: true, mode: 0o700 })
  await mkdir(wt, { recursive: true })
  await writeFile(join(wt, 'artifact.txt'), 'leftover\n')

  const work: CodingWork = {
    id: randomUUID(), sessionId: id, projectKey: 'removed-repo', projectBinding: 'a'.repeat(64),
    engine: 'claude', branch: `cumora/${id}`, title: 'Orphaned session', resumeId: null,
    operation: { kind: 'cleanup' },
  }
  const cleaned = await runCodingWork(work, null, new AbortController().signal, worktrees)
  assert.equal(cleaned.ok, true)
  assert.equal(cleaned.exitReason, 'Cleaned up')
  await assert.rejects(lstat(wt), { code: 'ENOENT' })
})

/** Spawn a real detached Node child process wired to the exact same two-stage
 *  SIGTERM (graceful) -> SIGKILL (force) contract as `runCodingWorktreeTurn`. */
function spawnFakeCodingProcess(
  input: CodingWorktreeTurnInput,
  script: string,
): Promise<{ detail: string; resumeId: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], {
      cwd: input.worktree,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let settled = false
    const onGraceful = () => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM')
          else child.kill('SIGTERM')
        } catch { /* already gone */ }
      }
    }
    const onForce = () => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL')
          else child.kill('SIGKILL')
        } catch { /* already gone */ }
      }
    }
    input.signal.addEventListener('abort', onGraceful, { once: true })
    input.forceSignal?.addEventListener('abort', onForce, { once: true })
    if (input.forceSignal?.aborted) onForce()
    else if (input.signal.aborted) onGraceful()

    const finish = (err: Error | null) => {
      if (settled) return
      settled = true
      input.signal.removeEventListener('abort', onGraceful)
      input.forceSignal?.removeEventListener('abort', onForce)
      if (err) reject(err)
      else resolve({ detail: stdout.trim() || 'Done', resumeId: input.resumeId ?? 'fake-resume' })
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
      input.onActivity?.()
    })
    child.stderr?.on('data', () => { input.onActivity?.() })
    child.once('error', (err) => finish(err))
    child.once('exit', (code) => {
      if (input.forceSignal?.aborted) finish(new CodingTurnAbortedError('force'))
      else if (input.signal.aborted) finish(new CodingTurnAbortedError('graceful'))
      else if (code === 0) finish(null)
      else finish(new Error(`fake coding process exited ${code}`))
    })
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 15))
  }
}

test('a stalled coding session never blocks other sessions (launch, send, cleanup) and force kill only kills the stalled process tree', async (t) => {
  const root = await fixture(t)
  const repo = join(root, 'primary')
  const remote = join(root, 'remote.git')
  const worktrees = join(root, 'worktrees')
  const projectsFile = join(root, 'coding-projects.json')
  git(root, 'init', '-b', 'main', repo)
  git(root, 'init', '--bare', remote)
  git(repo, 'config', 'user.name', 'Cumora Test')
  git(repo, 'config', 'user.email', 'cumora-test@example.invalid')
  git(repo, 'remote', 'add', 'origin', remote)
  await writeFile(join(repo, 'README'), 'base\n')
  git(repo, 'add', 'README')
  git(repo, 'commit', '-m', 'base')

  const project: LocalCodingProject = {
    key: 'demo', label: 'Demo', path: repo, base: 'main', remote: 'origin',
    remoteDigest: createHash('sha256').update(remote).digest('hex'),
  }
  await writeFile(projectsFile, JSON.stringify({ version: 1, projects: [project] }), { mode: 0o600 })
  const binding = codingProjectBinding(project)

  const sessionStalled = randomUUID()
  const sessionFresh = randomUUID()
  const sessionCleanup = randomUUID()
  const workStalledId = randomUUID()
  const workFreshId = randomUUID()
  const workSendId = randomUUID()
  const workCleanupId = randomUUID()

  // Pre-seed a worktree for sessionCleanup so cleanup has real work to remove while sessionStalled is stuck.
  const preCleanupWork: CodingWork = {
    id: randomUUID(), sessionId: sessionCleanup, projectKey: 'demo', projectBinding: binding,
    engine: 'codex', branch: `cumora/${sessionCleanup}`, title: 'Old session', resumeId: null,
    operation: { kind: 'launch', prompt: 'seed' },
  }
  await runCodingWork(preCleanupWork, project, new AbortController().signal, worktrees, async (args) => {
    await writeFile(join(args.worktree, 'old.txt'), 'old\n')
    return { detail: 'Seeded', resumeId: 'old-res' }
  })

  const queue: CodingWork[] = [
    {
      id: workStalledId, sessionId: sessionStalled, projectKey: 'demo', projectBinding: binding,
      engine: 'codex', branch: `cumora/${sessionStalled}`, title: 'Stalled session', resumeId: null,
      operation: { kind: 'launch', prompt: 'STALL_TRAP_SIGTERM' },
    },
    {
      id: workFreshId, sessionId: sessionFresh, projectKey: 'demo', projectBinding: binding,
      engine: 'codex', branch: `cumora/${sessionFresh}`, title: 'Fresh session', resumeId: null,
      operation: { kind: 'launch', prompt: 'FAST_WORK' },
    },
    {
      id: workCleanupId, sessionId: sessionCleanup, projectKey: 'demo', projectBinding: binding,
      engine: 'codex', branch: `cumora/${sessionCleanup}`, title: 'Cleanup session', resumeId: 'old-res',
      operation: { kind: 'cleanup' },
    },
  ]

  const reports = new Map<string, { ok: boolean; detail: string; endReason?: string; exitReason?: string; headSha?: string }>()
  let stalledReady = false
  let stalledSigtermReceived = false
  let releaseFreshSession!: () => void
  const freshReleaseGate = new Promise<void>((r) => { releaseFreshSession = r })
  let freshRunning = false

  const worker = createCodingWorker(
    async (path, body) => {
      if (path === '/api/computers/me/coding/claim') {
        const next = queue.shift() ?? null
        return { work: next, controls: [] } as never
      }
      if (/^\/api\/computers\/me\/coding\/work\/[^/]+\/progress$/.test(path)) {
        return { ok: true } as never
      }
      const match = /^\/api\/computers\/me\/coding\/work\/([^/]+)\/result$/.exec(path)
      if (match) {
        reports.set(match[1], body as { ok: boolean; detail: string; endReason?: string; exitReason?: string; headSha?: string })
        return { ok: true } as never
      }
      throw new Error(`unexpected path ${path}`)
    },
    projectsFile,
    join(root, 'repos'),
    worktrees,
    {
      turn: async (input) => {
        if (input.prompt.includes('STALL_TRAP_SIGTERM')) {
          const readyMarker = join(input.worktree, '.ready')
          const marker = join(input.worktree, '.sigterm-seen')
          const script = `
            const fs = require('node:fs');
            process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(marker)}, 'trapped'); });
            fs.writeFileSync(${JSON.stringify(readyMarker)}, 'ready');
            setInterval(() => {}, 1000);
          `
          const watch = setInterval(async () => {
            if (!stalledReady && await readFile(readyMarker, 'utf8').catch(() => '') === 'ready') stalledReady = true
            if (await readFile(marker, 'utf8').catch(() => '') === 'trapped') stalledSigtermReceived = true
          }, 15)
          try {
            return await spawnFakeCodingProcess(input, script)
          } finally {
            clearInterval(watch)
          }
        }
        if (input.prompt.includes('FAST_WORK')) {
          freshRunning = true
          await freshReleaseGate
          await writeFile(join(input.worktree, 'fresh.txt'), 'completed independently\n')
          return await spawnFakeCodingProcess(input, `console.log('Fresh turn finished')`)
        }
        await writeFile(join(input.worktree, 'followup.txt'), 'send turn ok\n')
        return await spawnFakeCodingProcess(input, `console.log('Send turn finished')`)
      },
    },
  )

  worker.pull()

  // Wait until BOTH stalled (SIGTERM trap installed) and fresh sessions are running concurrently AND cleanup finished!
  await waitFor(() => stalledReady && freshRunning && reports.has(workCleanupId))
  assert.equal(reports.get(workCleanupId)?.ok, true, 'cleanup for another session must finish while stalled session runs')
  await assert.rejects(lstat(join(worktrees, sessionCleanup)), { code: 'ENOENT' })

  // 1. Request graceful stop (SIGTERM) on the stalled session -> trapped, stays running!
  assert.equal(worker.control(sessionStalled, workStalledId, 'stop'), true)
  await waitFor(() => stalledSigtermReceived)
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(reports.has(workStalledId), false, 'graceful stop must not auto-SIGKILL a process trapping SIGTERM')
  assert.ok(worker.activeSessionIds.includes(sessionStalled), 'stalled session remains active until force kill')
  assert.ok(worker.activeSessionIds.includes(sessionFresh), 'fresh session stays unaffected')

  // 2. Escalate to force kill (SIGKILL) on ONLY the stalled session -> dies immediately, fresh session keeps running!
  assert.equal(worker.control(sessionStalled, workStalledId, 'kill'), true)
  await waitFor(() => reports.has(workStalledId))
  const stalledReport = reports.get(workStalledId)!
  assert.equal(stalledReport.ok, false)
  assert.equal(stalledReport.endReason, 'force_kill')
  assert.equal(stalledReport.exitReason, 'Force killed')
  assert.ok(worker.activeSessionIds.includes(sessionFresh), 'force kill of stalled session must NOT touch sibling session')

  // 3. Release fresh session -> completes and commits cleanly, then queue a follow-up `send` turn.
  releaseFreshSession()
  await waitFor(() => reports.has(workFreshId))
  assert.equal(reports.get(workFreshId)?.ok, true)
  assert.ok(reports.get(workFreshId)?.headSha)

  queue.push({
    id: workSendId, sessionId: sessionFresh, projectKey: 'demo', projectBinding: binding,
    engine: 'codex', branch: `cumora/${sessionFresh}`, title: 'Fresh session', resumeId: 'fake-resume',
    operation: { kind: 'send', prompt: 'SEND_FOLLOWUP' },
  })
  worker.pull()
  await waitFor(() => reports.has(workSendId))
  assert.equal(reports.get(workSendId)?.ok, true)

  // 4. Retry launch on the force-killed session (whose partial worktree already exists on disk) succeeds cleanly!
  const retryLaunchWork: CodingWork = {
    id: randomUUID(), sessionId: sessionStalled, projectKey: 'demo', projectBinding: binding,
    engine: 'codex', branch: `cumora/${sessionStalled}`, title: 'Stalled session', resumeId: null,
    operation: { kind: 'launch', prompt: 'RETRY_OK', retry: true },
  }
  const retried = await runCodingWork(retryLaunchWork, project, new AbortController().signal, worktrees, async (args) => {
    await writeFile(join(args.worktree, 'retried.txt'), 'ok\n')
    return { detail: 'Retried cleanly', resumeId: 'retry-res' }
  })
  assert.equal(retried.ok, true)
  assert.ok(retried.headSha)

  await worker.stop()
})

test('graceful stop terminates an obedient process cleanly with endReason graceful_stop, and idle/max-runtime timeouts enforce limits accurately', async (t) => {
  const root = await fixture(t)
  const repo = join(root, 'primary')
  const remote = join(root, 'remote.git')
  const worktrees = join(root, 'worktrees')
  const projectsFile = join(root, 'coding-projects.json')
  git(root, 'init', '-b', 'main', repo)
  git(root, 'init', '--bare', remote)
  git(repo, 'config', 'user.name', 'Cumora Test')
  git(repo, 'config', 'user.email', 'cumora-test@example.invalid')
  git(repo, 'remote', 'add', 'origin', remote)
  await writeFile(join(repo, 'README'), 'base\n')
  git(repo, 'add', 'README')
  git(repo, 'commit', '-m', 'base')

  const project: LocalCodingProject = {
    key: 'demo', label: 'Demo', path: repo, base: 'main', remote: 'origin',
    remoteDigest: createHash('sha256').update(remote).digest('hex'),
  }
  await writeFile(projectsFile, JSON.stringify({ version: 1, projects: [project] }), { mode: 0o600 })
  const binding = codingProjectBinding(project)

  const sessionGraceful = randomUUID()
  const workGracefulId = randomUUID()
  const sessionIdleSilent = randomUUID()
  const workIdleSilentId = randomUUID()
  const sessionIdleActive = randomUUID()
  const workIdleActiveId = randomUUID()
  const sessionMaxRuntime = randomUUID()
  const workMaxRuntimeId = randomUUID()
  const sessionPollKill = randomUUID()
  const workPollKillId = randomUUID()

  const queue: CodingWork[] = [
    {
      id: workGracefulId, sessionId: sessionGraceful, projectKey: 'demo', projectBinding: binding,
      engine: 'codex', branch: `cumora/${sessionGraceful}`, title: 'Graceful', resumeId: null,
      operation: { kind: 'launch', prompt: 'OBEY_SIGTERM' },
    },
    {
      id: workIdleSilentId, sessionId: sessionIdleSilent, projectKey: 'demo', projectBinding: binding,
      engine: 'codex', branch: `cumora/${sessionIdleSilent}`, title: 'Idle silent', resumeId: null,
      idleTimeoutMs: 180, maxRuntimeMs: 10_000,
      operation: { kind: 'launch', prompt: 'SILENT_HANG' },
    },
    {
      id: workIdleActiveId, sessionId: sessionIdleActive, projectKey: 'demo', projectBinding: binding,
      engine: 'codex', branch: `cumora/${sessionIdleActive}`, title: 'Idle active', resumeId: null,
      idleTimeoutMs: 260, maxRuntimeMs: 10_000,
      operation: { kind: 'launch', prompt: 'ACTIVE_CHATTY' },
    },
    {
      id: workMaxRuntimeId, sessionId: sessionMaxRuntime, projectKey: 'demo', projectBinding: binding,
      engine: 'codex', branch: `cumora/${sessionMaxRuntime}`, title: 'Max runtime', resumeId: null,
      idleTimeoutMs: 5_000, maxRuntimeMs: 220,
      operation: { kind: 'launch', prompt: 'ENDLESS_CHATTY' },
    },
    {
      id: workPollKillId, sessionId: sessionPollKill, projectKey: 'demo', projectBinding: binding,
      engine: 'codex', branch: `cumora/${sessionPollKill}`, title: 'Poll kill', resumeId: null,
      operation: { kind: 'launch', prompt: 'POLL_KILL_HANG' },
    },
  ]

  let pollControls: Array<{ workId: string; sessionId: string; mode: 'graceful' | 'force' }> = []
  const reports = new Map<string, { ok: boolean; detail: string; endReason?: string }>()
  let gracefulStarted = false
  let pollKillStarted = false

  const worker = createCodingWorker(
    async (path, body) => {
      if (path === '/api/computers/me/coding/claim') {
        return { work: queue.shift() ?? null, controls: pollControls } as never
      }
      if (/^\/api\/computers\/me\/coding\/work\/[^/]+\/progress$/.test(path)) {
        return { ok: true } as never
      }
      const match = /^\/api\/computers\/me\/coding\/work\/([^/]+)\/result$/.exec(path)
      if (match) {
        reports.set(match[1], body as { ok: boolean; detail: string; endReason?: string })
        return { ok: true } as never
      }
      throw new Error(`unexpected path ${path}`)
    },
    projectsFile,
    join(root, 'repos'),
    worktrees,
    {
      timeoutForceGraceMs: 80,
      turn: async (input) => {
        if (input.prompt.includes('OBEY_SIGTERM')) {
          gracefulStarted = true
          return spawnFakeCodingProcess(input, `
            process.on('SIGTERM', () => process.exit(0));
            setInterval(() => {}, 1000);
          `)
        }
        if (input.prompt.includes('SILENT_HANG')) {
          // Even if the silent hung process traps SIGTERM, timeout must escalate to SIGKILL.
          return spawnFakeCodingProcess(input, `
            process.on('SIGTERM', () => {});
            setInterval(() => {}, 1000);
          `)
        }
        if (input.prompt.includes('ACTIVE_CHATTY')) {
          await writeFile(join(input.worktree, 'active.txt'), 'active\n')
          // Emits output every 60ms for 420ms (> idleTimeoutMs=260ms), proving activity resets idle timer.
          return spawnFakeCodingProcess(input, `
            let n = 0;
            const t = setInterval(() => {
              console.log('tick ' + (++n));
              if (n >= 7) { clearInterval(t); process.exit(0); }
            }, 60);
          `)
        }
        if (input.prompt.includes('ENDLESS_CHATTY')) {
          // Emits output every 40ms so idle timeout never fires, but maxRuntimeMs=220ms must still stop it.
          return spawnFakeCodingProcess(input, `
            process.on('SIGTERM', () => {});
            setInterval(() => { console.log('still busy'); }, 40);
          `)
        }
        pollKillStarted = true
        return spawnFakeCodingProcess(input, `
          process.on('SIGTERM', () => {});
          setInterval(() => {}, 1000);
        `)
      },
    },
  )

  worker.pull()
  await waitFor(() => gracefulStarted && pollKillStarted)

  // Graceful stop on obedient process succeeds via SIGTERM alone.
  assert.equal(worker.control(sessionGraceful, workGracefulId, 'stop'), true)

  // Trigger poll-based kill control fallback via `/claim` without calling `worker.control(...)`.
  pollControls = [{ sessionId: sessionPollKill, workId: workPollKillId, mode: 'force' }]
  worker.pull()

  await waitFor(() =>
    reports.has(workGracefulId) &&
    reports.has(workIdleSilentId) &&
    reports.has(workIdleActiveId) &&
    reports.has(workMaxRuntimeId) &&
    reports.has(workPollKillId),
    10_000,
  )

  assert.equal(reports.get(workGracefulId)?.ok, false)
  assert.equal(reports.get(workGracefulId)?.endReason, 'graceful_stop')

  assert.equal(reports.get(workIdleSilentId)?.ok, false)
  assert.equal(reports.get(workIdleSilentId)?.endReason, 'timeout')
  assert.match(reports.get(workIdleSilentId)?.detail ?? '', /without activity/)

  assert.equal(reports.get(workIdleActiveId)?.ok, true, 'active output must keep resetting the inactivity timer')

  assert.equal(reports.get(workMaxRuntimeId)?.ok, false)
  assert.equal(reports.get(workMaxRuntimeId)?.endReason, 'timeout')
  assert.match(reports.get(workMaxRuntimeId)?.detail ?? '', /max runtime/)

  assert.equal(reports.get(workPollKillId)?.ok, false)
  assert.equal(reports.get(workPollKillId)?.endReason, 'force_kill')

  await worker.stop()
})

test('runCodingWorktreeTurn streams Claude activity and enforces two-stage SIGTERM -> SIGKILL strictly on the targeted child', { skip: process.platform === 'win32' }, async (t) => {
  const root = await fixture(t)
  const fakeBin = join(root, 'fake-bin')
  const wtA = join(root, 'wt-a')
  const wtB = join(root, 'wt-b')
  const gitDir = join(root, 'repo.git')
  const tmpA = join(root, 'tmp-a')
  const tmpB = join(root, 'tmp-b')
  await Promise.all([
    mkdir(fakeBin, { recursive: true }),
    mkdir(wtA, { recursive: true }),
    mkdir(wtB, { recursive: true }),
    mkdir(gitDir, { recursive: true }),
    mkdir(tmpA, { recursive: true }),
    mkdir(tmpB, { recursive: true }),
  ])

  const fakeClaude = join(fakeBin, 'claude')
  const fakeScript = [
    `#!${process.execPath}`,
    `const fs = require('node:fs');`,
    `const path = require('node:path');`,
    `const argv = process.argv.slice(2);`,
    `if (argv.includes('--version')) { console.log('9.9.9 (Claude Code)'); process.exit(0); }`,
    `let prompt = '';`,
    `process.stdin.setEncoding('utf8');`,
    `process.stdin.on('data', (c) => { prompt += c; });`,
    `process.stdin.on('end', () => {`,
    `  fs.writeFileSync(path.join(process.cwd(), '.argv.json'), JSON.stringify(argv));`,
    `  console.log(JSON.stringify({ type: 'system', subtype: 'init', pid: process.pid }));`,
    `  if (prompt.includes('TRAP_SIGTERM')) {`,
    `    process.on('SIGTERM', () => {`,
    `      fs.writeFileSync(path.join(process.cwd(), '.trapped'), 'yes');`,
    `      console.log(JSON.stringify({ type: 'assistant', text: 'trapped' }));`,
    `    });`,
    `    setInterval(() => {}, 1000);`,
    `    return;`,
    `  }`,
    `  if (prompt.includes('WAIT_RELEASE')) {`,
    `    const flag = path.join(process.cwd(), '.release');`,
    `    const tick = setInterval(() => {`,
    `      if (fs.existsSync(flag)) {`,
    `        clearInterval(tick);`,
    `        console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'claude-sibling-1', result: 'Sibling succeeded' }));`,
    `        process.exit(0);`,
    `      }`,
    `    }, 20);`,
    `    return;`,
    `  }`,
    `});`,
  ].join('\n')
  await writeFile(fakeClaude, fakeScript, { mode: 0o755 })

  const prevPath = process.env.PATH
  process.env.PATH = `${fakeBin}:${prevPath ?? ''}`
  try {
    const gracefulA = new AbortController()
    const forceA = new AbortController()
    const gracefulB = new AbortController()
    const forceB = new AbortController()
    let activityA = 0
    let activityB = 0

    const turnA = runCodingWorktreeTurn({
      engine: 'claude', worktree: wtA, repoGitDir: gitDir, workerTmp: tmpA,
      prompt: 'TRAP_SIGTERM', resumeId: null,
      signal: gracefulA.signal, forceSignal: forceA.signal,
      onActivity: () => { activityA++ },
    })
    const turnB = runCodingWorktreeTurn({
      engine: 'claude', worktree: wtB, repoGitDir: gitDir, workerTmp: tmpB,
      prompt: 'WAIT_RELEASE', resumeId: null,
      signal: gracefulB.signal, forceSignal: forceB.signal,
      onActivity: () => { activityB++ },
    })

    // Wait for both real detached processes to emit stream-json init activity.
    await waitFor(() => activityA > 0 && activityB > 0)
    const argvA = JSON.parse(await readFile(join(wtA, '.argv.json'), 'utf8')) as string[]
    assert.ok(argvA.includes('stream-json'), 'Claude coding turns must stream JSONL for live activity tracking')
    assert.ok(argvA.includes('--verbose'))

    // Graceful stop (SIGTERM) reaches A, A traps it and stays alive.
    let settledA = false
    const settledPromiseA = turnA.then(() => { settledA = true; return null }, (e) => { settledA = true; return e })
    gracefulA.abort()
    await (async () => {
      const deadline = Date.now() + 3_000
      while (Date.now() < deadline) {
        if (await readFile(join(wtA, '.trapped'), 'utf8').catch(() => '') === 'yes') return
        await new Promise((r) => setTimeout(r, 15))
      }
      throw new Error('expected fake claude process A to receive SIGTERM')
    })()
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(settledA, false, 'graceful stop must NOT auto-SIGKILL trapped child A')

    // Force kill (SIGKILL) terminates ONLY A; sibling process B stays alive and finishes cleanly!
    forceA.abort()
    const errA = await settledPromiseA
    assert.ok(errA instanceof CodingTurnAbortedError)
    assert.equal(errA.mode, 'force')

    await writeFile(join(wtB, '.release'), 'go')
    const resB = await turnB
    assert.equal(resB.resumeId, 'claude-sibling-1')
    assert.equal(resB.detail, 'Sibling succeeded')
  } finally {
    process.env.PATH = prevPath
  }
})
