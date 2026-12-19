/**
 * Dragging a room in the chat list drags that room alone.
 *
 * Chromium and WebKit build a drag image from the dragged element and the
 * full box of every descendant with its own layer, ignoring overflow clips.
 * An animated emoji in a room's preview (components/SkypeEmoji.tsx) is a frame
 * strip as tall as all of its frames, moved by transform inside a one-frame
 * slot. Without a rule for the snapshot, the image of a dragged room grew to
 * the strip's height and carried the headers and rows around it.
 *
 * No browser runs in this suite, so the stylesheet is what can be checked.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

const CHAT_CSS = new URL('../src/app/styles/chat.css', import.meta.url)

describe('a dragged room carries only itself', () => {
  it('shrinks the emoji frame strip to one still frame while a drag image is taken', async () => {
    const css = await readFile(CHAT_CSS, 'utf8')
    const rule = /:-webkit-drag\s+\.nx-skype::before\s*\{([^}]*)\}/.exec(css)
    assert.ok(rule, 'no :-webkit-drag rule for .nx-skype::before: a room with an emoji in its preview drags the rows around it')
    assert.match(rule[1], /height:\s*100%/, 'the strip keeps its full height in the drag image')
    assert.match(rule[1], /animation:\s*none/, 'the strip keeps moving out of its slot in the drag image')
  })
})
