/**
 * What the composer reads out of its draft as the person types: an `@name`
 * being typed (the mention picker) and a `/command` at the start (the command
 * list). Plain string work, so tests run it in node.
 */

export interface MentionQuery { start: number; query: string }

/** `@query` right before the caret. The `@` starts the draft, follows
 *  whitespace, or follows another mention chip: the browser puts a `@` typed
 *  after a chip between the chip and its trailing space, so it lands right
 *  after the chip's `@id`. A space in the query, or a query past 30
 *  characters, is not a mention any more. */
export function mentionAt(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0) return null
  const prev = at === 0 ? '' : text[at - 1]
  const afterChip = /@[A-Za-z][\w-]*$/.test(text.slice(0, at))
  const query = before.slice(at + 1)
  if ((prev && !/\s/.test(prev) && !afterChip) || /\s/.test(query) || query.length > 30) return null
  return { start: at, query }
}

/** The draft with the typed `@query` replaced by `@token` and a space, and a
 *  space before it where it follows another chip. */
export function withMention(text: string, mention: MentionQuery, token: string): string {
  const before = text.slice(0, mention.start)
  const after = text.slice(mention.start + 1 + mention.query.length)
  const sep = before && !/\s$/.test(before) ? ' ' : ''
  return `${before}${sep}@${token} ${after}`.replace(/ {2,}$/, ' ')
}

/** What the + menu's Mention types at the caret: `@`, with a space before it
 *  when the caret ends a word, so the picker opens. */
export function mentionTrigger(text: string, caret: number): string {
  const prev = caret > 0 ? text[caret - 1] : ''
  return prev && !/\s/.test(prev) ? ' @' : '@'
}

export interface SlashCommand {
  id: 'poll'
  /** What else finds it, in the app's languages. */
  keywords: readonly string[]
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: 'poll', keywords: ['poll', 'vote', '投票', '투표'] },
]

/** The query of a `/command` the draft starts with, up to the caret, or null
 *  once the caret is before the slash or a space or line break follows it. */
export function slashAt(text: string, caret: number): string | null {
  if (text[0] !== '/' || caret < 1) return null
  const typed = text.slice(0, caret)
  return /\s/.test(typed) ? null : typed.slice(1)
}

export function slashMatches(query: string): SlashCommand[] {
  const q = query.toLowerCase()
  return SLASH_COMMANDS.filter((c) => c.id.startsWith(q) || c.keywords.some((k) => k.toLowerCase().startsWith(q)))
}
