/** What a working agent does with the tool it runs. Its mascot acts each kind
 *  out (src/app/avatar/acts.ts). */
export const TOOL_KINDS = ['read', 'write', 'terminal', 'search', 'web'] as const
export type ToolKind = (typeof TOOL_KINDS)[number]

export const isToolKind = (value: unknown): value is ToolKind =>
  typeof value === 'string' && (TOOL_KINDS as readonly string[]).includes(value)
