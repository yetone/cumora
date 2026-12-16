import type { ApiAgentRunStatus, ApiAgentWorkspaceFile } from '@/api/client'
import type { MessageKey } from '@/lib/i18n'

export type Tone = 'run' | 'ok' | 'bad' | 'warn' | 'mute'

/** `agent_runs.status` is plain text on the server, so a newer server can send
 *  a status this build does not know; `runStatus` returns null for it. */
const RUN_STATUS: Record<ApiAgentRunStatus, { key: MessageKey; tone: Tone }> = {
  running: { key: 'obs.status.running', tone: 'run' },
  stalled: { key: 'obs.status.stalled', tone: 'warn' },
  failed: { key: 'obs.status.failed', tone: 'bad' },
  completed: { key: 'obs.status.completed', tone: 'ok' },
  skipped: { key: 'obs.status.skipped', tone: 'mute' },
}

export function runStatus(status: string): { key: MessageKey; tone: Tone } | null {
  return Object.hasOwn(RUN_STATUS, status) ? RUN_STATUS[status as ApiAgentRunStatus] : null
}

export interface TreeNode {
  name: string
  path: string
  kind: 'folder' | 'file'
  children: TreeNode[]
  file?: ApiAgentWorkspaceFile
}

/** Folders for every `/`-separated prefix, folders before files, then by name. */
export function buildFileTree(files: ApiAgentWorkspaceFile[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', kind: 'folder', children: [] }
  for (const f of files) {
    const segs = f.path.split('/')
    let cursor = root
    segs.forEach((name, i) => {
      const kind = i === segs.length - 1 ? 'file' : 'folder'
      const path = segs.slice(0, i + 1).join('/')
      let next = cursor.children.find((c) => c.name === name && c.kind === kind)
      if (!next) {
        next = { name, path, kind, children: [], file: kind === 'file' ? f : undefined }
        cursor.children.push(next)
      }
      cursor = next
    })
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1))
    for (const n of nodes) sort(n.children)
  }
  sort(root.children)
  return root.children
}

export function extOf(path: string): string {
  const name = path.split('/').pop() ?? ''
  return name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
}

const CODE_LANGS: Record<string, string> = {
  json: 'json', yaml: 'yaml', yml: 'yaml', ts: 'typescript', tsx: 'tsx',
  js: 'javascript', jsx: 'jsx', py: 'python', sh: 'bash', go: 'go',
  rs: 'rust', sql: 'sql', css: 'css', html: 'html',
}

export function fileView(path: string): { kind: 'markdown' } | { kind: 'code'; lang: string } | { kind: 'text' } {
  const ext = extOf(path)
  if (ext === 'md' || ext === 'markdown') return { kind: 'markdown' }
  return CODE_LANGS[ext] ? { kind: 'code', lang: CODE_LANGS[ext] } : { kind: 'text' }
}

export function usd(n: number): string {
  const a = Math.abs(n)
  const digits = a >= 1 ? 2 : a >= 0.01 ? 4 : 6
  const s = a.toFixed(digits).replace(/(\.\d\d\d*?)0+$/, '$1')
  return `${n < 0 ? '-' : ''}$${s}`
}

export function perMillion(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
}

export function signedUsd(n: number): string {
  return n >= 0 ? `+${usd(n)}` : usd(n)
}

/** The server's fixed cheap aliases (claude → haiku, codex → a mini, grok →
 *  grok-4.5); Cursor and OpenCode report the configured model. */
export function isSmallModel(model: string): boolean {
  return /haiku|mini|grok-4\.5/i.test(model)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** A payload the server may have cut: `{ text, length, truncated }`, or a string. */
export function traceText(value: unknown): { text: string; length?: number; truncated: boolean } | null {
  if (typeof value === 'string') return { text: value, truncated: false }
  if (!isRecord(value) || typeof value.text !== 'string') return null
  return { text: value.text, length: typeof value.length === 'number' ? value.length : undefined, truncated: value.truncated === true }
}

export function pretty(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2)
  } catch {
    return String(value)
  }
}
