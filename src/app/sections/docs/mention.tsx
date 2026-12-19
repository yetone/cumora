/**
 * The editor's @mention: TipTap's Mention extension on the participant store.
 * Typing `@` opens a list of people and agents beside the caret; picking one
 * inserts a `mention` node carrying `{ id, label }`, which travels through
 * the Y.Doc like any other inline content, so the server's notifier reads
 * canonical ids instead of matching names.
 */
import { createRef, forwardRef, useEffect, useImperativeHandle, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { SuggestionOptions } from '@tiptap/suggestion'
import Mention from '@tiptap/extension-mention'
import { useT } from '@/lib/i18n'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'
import { Avatar } from '../../ui/Avatar'

interface ListHandle {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean
}

const MentionList = forwardRef<ListHandle, { items: Participant[]; command: (p: { id: string; label: string }) => void }>(
  function MentionList({ items, command }, ref) {
    const t = useT()
    const [hi, setHi] = useState(0)
    useEffect(() => { setHi(0) }, [items])
    const pick = (i: number) => {
      const p = items[i]
      if (p) command({ id: p.id, label: p.name })
    }
    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        if (event.key === 'ArrowDown') { setHi((i) => (i + 1) % Math.max(items.length, 1)); return true }
        if (event.key === 'ArrowUp') { setHi((i) => (i + items.length - 1) % Math.max(items.length, 1)); return true }
        if (event.key === 'Enter' || event.key === 'Tab') { pick(hi); return true }
        return false
      },
    }))
    if (items.length === 0) return <p className="nx-doc-mentions__none">{t('docEdit.mentionNone')}</p>
    return (
      <div role="listbox" aria-label={t('docEdit.mentions')}>
        {items.map((p, i) => (
          <button
            key={p.id}
            type="button"
            role="option"
            aria-selected={i === hi}
            data-highlighted={i === hi || undefined}
            className="nx-menu__item"
            // TipTap drops the suggestion on blur, which a click would cause first.
            onMouseDown={(e) => { e.preventDefault(); pick(i) }}
            onMouseEnter={() => setHi(i)}
          >
            <Avatar p={p} size={20} />
            <span className="nx-menu__text">{p.name}</span>
            <span className="nx-menu__detail">{p.role ?? t(p.kind === 'agent' ? 'boards.agent' : 'boards.teammate')}</span>
          </button>
        ))}
      </div>
    )
  },
)

/** Best matches first: an id or name that starts with the query beats one that contains it. */
function candidates(all: Participant[], query: string): Participant[] {
  const q = query.toLowerCase().trim()
  if (!q) return all.slice(0, 8)
  const scored: Array<{ p: Participant; score: number }> = []
  for (const p of all) {
    const name = p.name.toLowerCase()
    const id = p.id.toLowerCase()
    const score = id.startsWith(q) ? 5 : name.startsWith(q) ? 4 : id.includes(q) ? 2 : name.includes(q) ? 1 : 0
    if (score > 0) scored.push({ p, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, 8).map((s) => s.p)
}

/** The list floats beside the caret, outside the editor's clipped scroller. */
class Popup {
  private el = document.createElement('div')
  private root: Root
  readonly ref = createRef<ListHandle>()

  constructor() {
    this.el.className = 'nx-menu nx-doc-mentions'
    this.el.style.display = 'none'
    document.body.appendChild(this.el)
    this.root = createRoot(this.el)
  }

  place(rect: DOMRect | null) {
    if (!rect) {
      this.el.style.display = 'none'
      return
    }
    this.el.style.display = ''
    const height = 280
    const width = 260
    const above = rect.bottom + 6 + height > window.innerHeight
    this.el.style.top = above ? '' : `${rect.bottom + 6}px`
    this.el.style.bottom = above ? `${window.innerHeight - rect.top + 6}px` : ''
    this.el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`
  }

  render(items: Participant[], command: (p: { id: string; label: string }) => void) {
    this.root.render(<MentionList ref={this.ref} items={items} command={command} />)
  }

  destroy() {
    // React cannot unmount a root while it renders, and TipTap calls this from a render.
    setTimeout(() => {
      this.root.unmount()
      this.el.remove()
    }, 0)
  }
}

function suggestion(): Partial<SuggestionOptions> {
  return {
    char: '@',
    allowSpaces: false,
    // The default only opens after a space or at a line start. Chinese prose
    // has no spaces, so mentions would never open there.
    allowedPrefixes: null,
    items: ({ query }: { query: string }) => candidates(Object.values(useParticipants.getState().byId), query),
    render: () => {
      let popup: Popup | null = null
      // TipTap makes a new `command` on every update; a pick made from an older render must reach the newest.
      let latest: ((p: { id: string; label: string }) => void) | null = null
      const paint = (props: { items: Participant[]; command: (p: { id: string; label: string }) => void; clientRect?: (() => DOMRect | null) | null }) => {
        if (!popup) return
        latest = props.command
        popup.render(props.items, (p) => latest?.(p))
        popup.place(props.clientRect ? props.clientRect() : null)
      }
      return {
        onStart: (props) => {
          popup = new Popup()
          paint(props as never)
        },
        onUpdate: (props) => paint(props as never),
        onKeyDown: (props) => {
          if (props.event.key === 'Escape') {
            popup?.destroy()
            popup = null
            return true
          }
          return popup?.ref.current?.onKeyDown({ event: props.event }) ?? false
        },
        onExit: () => {
          popup?.destroy()
          popup = null
        },
      }
    },
  }
}

export function mentionExtension() {
  return Mention.configure({
    HTMLAttributes: { class: 'mention' },
    renderText: ({ node }) => `@${String(node.attrs.label ?? node.attrs.id ?? '')}`,
    suggestion: suggestion() as never,
  })
}
