/**
 * The desktop's panel beside a room: one column that stacks what messages
 * point at (stack.tsx draws its header and its top item). A link clicked in
 * it goes on top. The room panel (RightPanel.tsx) is its floor and shows
 * again once the stack closes. Threads, profiles and events share the room
 * panel's width and grip; documents and boards open wider.
 */
import { useRef } from 'react'
import { useT } from '@/lib/i18n'
import { markPanelClick, encodePeek, useRoute } from '../router'
import { PeekBody, StackHead, usePanelLife, useStepDirection } from './stack'
import { InPanel } from './state'

export function PanelStack({ onResizeStart }: { onResizeStart?: (e: React.MouseEvent) => void }) {
  const t = useT()
  const route = useRoute()
  const box = useRef<HTMLElement>(null)
  usePanelLife(box, route.stack, false)
  const dir = useStepDirection(route.stack.length)
  const top = route.stack[route.stack.length - 1]
  if (!top) return null
  return (
    <InPanel.Provider value>
      <aside ref={box} className="nx-stack" tabIndex={-1} aria-label={t('panel.label')} onClickCapture={markPanelClick}>
        {onResizeStart && <div className="nx-panel__grip" onMouseDown={onResizeStart} aria-hidden />}
        <StackHead route={route} phone={false} />
        <div key={encodePeek(top)} className="nx-stack__body" data-dir={dir}>
          <PeekBody p={top} convoId={route.section === 'chats' ? route.id : null} phone={false} />
        </div>
      </aside>
    </InPanel.Provider>
  )
}
