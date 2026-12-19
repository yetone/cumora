export const REDACTED = '[redacted]'
const R = REDACTED

function looksEncoded(token: string): boolean {
  return /[0-9+/=]/.test(token) || /[A-Z]/.test(token.slice(1))
}

const KEY_BEGIN = '-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----'
const KEY_END = '-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----'

const PRIVATE_KEY = new RegExp(`(${KEY_BEGIN})(?:(?!-----)[\\s\\S])*(${KEY_END})`, 'g')

const SECRET_PATTERNS: Array<[RegExp, string | ((match: string, ...groups: string[]) => string)]> = [
  [/\b([a-z][a-z0-9]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, `$1${R}@`],
  [/\b(https?:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/)[\w/-]+/g, `$1${R}`],
  [/\b(https?:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/)[\w/-]+/g, `$1${R}`],
  [/\b((?:proxy-)?authorization)\s*[:=]\s*(?:(?:bearer|basic|token|digest)\s+)?[^\s,;'"()[\]{}]+/gi, `$1: ${R}`],
  [/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${R}`],
  [/\b(basic)\s+([A-Za-z0-9+/]{8,}={0,2})/gi, (match, scheme, token) => (looksEncoded(token) ? `${scheme} ${R}` : match)],
  [/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, R],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, R],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, R],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, R],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, R],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, R],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, R],
  [/\bAIza[A-Za-z0-9_-]{35}/g, R],
  [/(?<!\d)\d{5,16}:AA[A-Za-z0-9_-]{33}/g, R],
]

const SECRET_NAME = /token|key|secret|password|passwd/i
const NAMED: Array<[name: RegExp, value: RegExp]> = [
  [/(?<![\w-])--([\w-]+)(?:=|\s+)/g, /"[^"]*"|'[^']*'|\S+/y],
  [/(?<!\w)(\w+)\s*=\s*/g, /"[^"]*"|'[^']*'|[^\s&"']+/y],
  [/"([\w-]+)"\s*:\s*/g, /"[^"]*"/y],
  [/(?<![\w-])([\w-]+)\s*:\s*/g, /"[^"]*"|'[^']*'|[^\s,;]+/y],
]

function redactNamed(text: string, name: RegExp, value: RegExp): string {
  let out = ''
  let done = 0
  name.lastIndex = 0
  for (let m = name.exec(text); m; m = name.exec(text)) {
    if (!SECRET_NAME.test(m[1])) continue
    value.lastIndex = name.lastIndex
    const v = value.exec(text)
    if (!v) continue
    const quote = v[0][0] === '"' || v[0][0] === "'" ? v[0][0] : ''
    out += `${text.slice(done, name.lastIndex)}${quote}${R}${quote}`
    done = name.lastIndex = value.lastIndex
  }
  return out + text.slice(done)
}

/** Replaces every credential shape in `text` with [redacted]. Each pattern runs in time linear in
 *  the line, so a 256 KB line cannot stall the event loop. */
export function redact(text: string): string {
  let out = text.replace(PRIVATE_KEY, `$1${R}$2`)
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement as (substring: string, ...args: string[]) => string)
  }
  for (const [name, value] of NAMED) out = redactNamed(out, name, value)
  return out
}
