/** "This message @-mentions that participant": an exact `@<id>` token, not the
 *  start of a longer id, not the tail of an email address, any letter case.
 *  `@all` is a broadcast and never reads as naming anyone.
 *
 *  One source for JavaScript `RegExp` and PostgreSQL `~*`, which is why the
 *  classes are spelled out: PostgreSQL's `\w` also takes non-ASCII letters. */
export function mentionPattern(participantId: string): string {
  const id = participantId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return `(^|[^A-Za-z0-9_@])@${id}(?![A-Za-z0-9_-])`
}

export function mentions(body: string, participantId: string): boolean {
  return new RegExp(mentionPattern(participantId), 'i').test(body)
}
