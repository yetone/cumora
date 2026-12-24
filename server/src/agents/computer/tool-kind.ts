/**
 * Sorts an engine's tool calls by what the agent does with them
 * (shared/toolKind.ts), which its status carries for its avatar to act out.
 * Pure: the daemon bundle imports it.
 */
import type { ToolKind } from '../../../../shared/toolKind.js'

// The tool names of Claude Code, then those of cloud agents (tools-shared.ts).
// A tool missing here (MCP, Skill, Task...) has no kind, and the avatar plays
// the generic work animation.
const BY_NAME: Record<string, ToolKind> = {
  Read: 'read',
  NotebookRead: 'read',
  LS: 'read',
  Write: 'write',
  Edit: 'write',
  MultiEdit: 'write',
  NotebookEdit: 'write',
  Grep: 'search',
  Glob: 'search',
  WebFetch: 'web',
  WebSearch: 'web',
  Bash: 'terminal',
  BashOutput: 'terminal',
  bash: 'terminal',
  read_file: 'read',
  write_file: 'write',
  edit_file: 'write',
}

// Agents read and write the workspace through the cumora CLI, so its commands
// count as what they do there. In the sandbox it is a tool of its own, and
// without one a command in Bash.
const CLI: Record<string, ToolKind> = {
  reply: 'write',
  send: 'write',
  dm: 'write',
  email: 'write',
  glance: 'read',
  messages: 'read',
  inbox: 'read',
  thread: 'read',
  search: 'search',
}

interface ToolInput { argv?: unknown; command?: unknown }

function cliVerb(name: string, input: ToolInput | undefined): string {
  const { argv, command } = input ?? {}
  if (name === 'mcp__cumora__cli') return Array.isArray(argv) && typeof argv[0] === 'string' ? argv[0] : ''
  const line = (name === 'Bash' || name === 'bash') && typeof command === 'string' ? command : ''
  return /^\s*cumora\s+([a-z-]+)/.exec(line)?.[1] ?? ''
}

export const toolKindOf = (name: string, input?: ToolInput): ToolKind | null =>
  CLI[cliVerb(name, input)] ?? BY_NAME[name] ?? null

/** What several tool calls do: the kind of the first one that has a kind. */
export const toolKindOfAll = (calls: ReadonlyArray<{ name: string; input?: ToolInput }>): ToolKind | null =>
  calls.map(({ name, input }) => toolKindOf(name, input)).find((kind) => kind !== null) ?? null

/** What the tool calls in a Claude assistant message do, or undefined if it has none. */
export function toolKindIn(content: unknown): ToolKind | null | undefined {
  if (!Array.isArray(content)) return undefined
  const calls = content.filter((block) => block?.type === 'tool_use' && typeof block.name === 'string')
  return calls.length === 0 ? undefined : toolKindOfAll(calls)
}
