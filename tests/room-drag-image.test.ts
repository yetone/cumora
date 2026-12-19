/**
 * Dragging a room in the chat list drags that room alone.
 *
 * Chromium and WebKit size a drag image to the dragged element and the full
 * box of every descendant with its own layer, ignoring overflow clips, and
 * Chromium paints whatever lies inside that box. An animated emoji in a
 * room's preview (components/SkypeEmoji.tsx) is a clipping box around a frame
 * strip as tall as all of its frames, and both are layers. A dragged room's
 * image grew by the strip's height, or out to an emoji clipped past the end of
 * a long preview, and carried the rows or the chat around the room.
 *
 * No browser runs in this suite, so the stylesheet is what can be checked.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

const chatCss = () => readFile(new URL('../src/app/styles/chat.css', import.meta.url), 'utf8')

describe('a dragged room carries only itself', () => {
  it('takes the emoji box off its own layer while a drag image is taken', async () => {
    const rule = /:-webkit-drag\s+\.nx-skype\s*\{([^}]*)\}/.exec(await chatCss())
    assert.ok(rule, 'no :-webkit-drag rule for .nx-skype: an emoji clipped past the end of a long preview widens a dragged room over the chat')
    assert.match(rule[1], /position:\s*static/)
    assert.match(rule[1], /overflow:\s*visible/)
  })

  it('makes the frame strip one still frame with no layer while a drag image is taken', async () => {
    const rule = /:-webkit-drag\s+\.nx-skype::before\s*\{([^}]*)\}/.exec(await chatCss())
    assert.ok(rule, 'no :-webkit-drag rule for .nx-skype::before: the strip stretches a dragged room over the rows around it')
    for (const declaration of [/position:\s*static/, /height:\s*100%/, /animation:\s*none/, /will-change:\s*auto/]) {
      assert.match(rule[1], declaration)
    }
  })
})
