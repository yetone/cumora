import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toolKindIn, toolKindOf, toolKindOfAll } from '../agents/computer/tool-kind.js'
import { TOOL_DEFS_RESPONSES } from '../agents/tools-shared.js'

test('tool calls are sorted by what the agent does with them', () => {
  assert.equal(toolKindOf('Read'), 'read')
  assert.equal(toolKindOf('MultiEdit'), 'write')
  assert.equal(toolKindOf('Glob'), 'search')
  assert.equal(toolKindOf('WebFetch'), 'web')
  const bash = (command: string) => toolKindOf('Bash', { command })
  assert.equal(bash('npm test'), 'terminal')
  assert.equal(toolKindOf('mcp__linear__create_issue', { argv: ['reply'] }), null)
  // The cumora CLI is how agents read and write the workspace.
  assert.equal(bash('cumora reply --to room "done"'), 'write')
  assert.equal(bash('  cumora glance room'), 'read')
  assert.equal(bash('cumora whoami'), 'terminal')
  const cli = (...argv: unknown[]) => toolKindOf('mcp__cumora__cli', { argv })
  assert.deepEqual([cli('reply', 'room', 'done'), cli('inbox'), cli('search', 'x'), cli('whoami'), cli()], ['write', 'read', 'search', null, null])
})

test('the calls of a cloud agent have the kind of the first one that has any', () => {
  const bash = (command: string) => ({ name: 'bash', input: { command } })
  assert.equal(toolKindOfAll([{ name: 'set_turn_status' }, bash('cumora search x'), bash('ls')]), 'search')
  assert.equal(toolKindOfAll([bash('npm test')]), 'terminal')
  assert.equal(toolKindOfAll([{ name: 'set_turn_status', input: {} }]), null)
  const kinds = TOOL_DEFS_RESPONSES.map(({ name }) => [name, toolKindOf(name)])
  assert.deepEqual(Object.fromEntries(kinds), { bash: 'terminal', set_turn_status: null, read_file: 'read', write_file: 'write', edit_file: 'write' })
})

test('an assistant message says which kind of tool it calls, if it calls any', () => {
  const call = (name: string, input: unknown = {}) => ({ type: 'tool_use', name, input })
  assert.equal(toolKindIn([{ type: 'text', text: 'Read' }, call('Skill'), call('Bash', { command: 'cumora search x' })]), 'search')
  assert.equal(toolKindIn([call('Skill')]), null)
  assert.equal(toolKindIn([call('Bash', { command: 1 }), call('Read')]), 'terminal')
  assert.equal(toolKindIn([call('mcp__cumora__cli', null), call('mcp__cumora__cli', { argv: 'reply' })]), null)
  // A model can send anything, also an object that has no text.
  const odd = { toString: 1 }
  assert.deepEqual([toolKindOf('bash', { command: odd }), toolKindOf('mcp__cumora__cli', { argv: [odd] })], ['terminal', null])
  for (const none of [[{ type: 'text', text: 'done' }], [null], 'text', undefined]) assert.equal(toolKindIn(none), undefined)
})
