import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { CodingWork } from '../../../shared/coding.js'
import {
  checkCodingBranch, codingProjectBinding, createCodingWorker, parseGithubRepoFromRemote,
  readCodingProjects, runCodingProjectCli, runCodingWork, verifyCodingGitFile,
  type LocalCodingProject,
} from '../agents/computer/coding-worker.js'
import { claudeCodingFlags, codexCodingExecArgs } from '../agents/computer/engine.js'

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
  await new Promise((r) => setTimeout(r, 50))
  await worker.stop()
  assert.equal(reports, 1)
  assert.equal(claims, 2, 'worker must recover from 404 report and continue claiming subsequent jobs')
})
