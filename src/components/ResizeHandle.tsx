/** Thin vertical grip on a sidebar's right edge. Invisible until hovered or
 *  dragged, so the affordance is there without cluttering the layout. */
export function ResizeHandle({ onMouseDown }: { onMouseDown: (e: React.MouseEvent) => void }) {
  return <div onMouseDown={onMouseDown} aria-hidden="true" className="nx-resize" />
}
