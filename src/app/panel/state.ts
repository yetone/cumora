/**
 * What the room view and the panels beside it share. The message the open
 * panel came from: the room tints it while the panel stays open, and the
 * panel gives it focus back when it closes.
 */
import { createContext } from 'react'
import { create } from 'zustand'

let pressed: { id: string; at: number } | null = null

/** A click landed in this message's row (the transcript's capture phase). */
export function notePress(id: string): void {
  pressed = { id, at: Date.now() }
}

/** The message a click landed in just now: what opened the panel, if anything did. */
export function lastPress(): string | null {
  return pressed && Date.now() - pressed.at < 2000 ? pressed.id : null
}

export const usePanelSource = create<{ id: string | null }>(() => ({ id: null }))

/** True inside a panel (a room's panel, the panel stack, the phone's sheet): a
 *  person's name there opens their profile in the stack instead of leaving for
 *  the Agents section. */
export const InPanel = createContext(false)
