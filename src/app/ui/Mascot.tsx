/**
 * The mascot: one flat cloud whose eyes, mouth and waving arm switch with its
 * mood, so a new expression is a new part, never a new picture. It blinks
 * every 4 to 7 s, now and then twice, unless the reader asked for less motion.
 */
import { useEffect, useId, useRef, type RefObject } from 'react'
import '../styles/mascot.css'

export type MascotMood = 'idle' | 'happy' | 'sleep' | 'wave'

const BODY = (
  <>
    <circle cx="76" cy="90" r="30" />
    <circle cx="119" cy="66" r="40" />
    <circle cx="164" cy="86" r="31" />
    <rect x="30" y="84" width="180" height="64" rx="32" />
  </>
)
const ARM = (
  <>
    <rect x="176.5" y="90" width="62" height="20" rx="10" transform="rotate(-50 207.5 100)" />
    <circle cx="226" cy="72" r="15" />
    <circle cx="216.5" cy="55.5" r="8" />
    <circle cx="231" cy="53.5" r="8" />
    <circle cx="242.5" cy="62.5" r="8" />
  </>
)
const STAR = 'M0-8C1-1 1-1 8 0C1 1 1 1 0 8C-1 1-1 1-8 0C-1-1-1-1 0-8Z'
const BLINK: Keyframe[] = [{ transform: 'scaleY(1)' }, { transform: 'scaleY(0.1)', offset: 0.3 }, { transform: 'scaleY(0.1)', offset: 0.5 }, { transform: 'scaleY(1)' }]

function useBlink(eyes: RefObject<SVGGElement>) {
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
    const blink = () => { if (!reduce.matches) eyes.current?.animate(BLINK, { duration: 220, easing: 'ease-in-out' }) }
    let timer = 0
    const schedule = () => {
      timer = window.setTimeout(() => {
        blink()
        if (Math.random() < 0.18) timer = window.setTimeout(() => { blink(); schedule() }, 290)
        else schedule()
      }, 4000 + Math.random() * 3000)
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [eyes])
}

/** `height` in px; below 100 the outline thickens and the eyes grow so the
 *  face still reads at the 56px mark. */
export function Mascot({ mood = 'idle', height, faceRef }: { mood?: MascotMood; height: number; faceRef?: RefObject<SVGGElement> }) {
  const clip = `nx-mascot-${useId().replace(/:/g, '')}`
  const eyes = useRef<SVGGElement>(null)
  useBlink(eyes)
  const small = height < 100
  const line = small ? 5.5 : 2.4
  const eye = small ? 1.12 : 1
  return (
    <svg className="nx-mascot" data-mood={mood} width={height * 1.25} height={height} viewBox="20 14 200 160" aria-hidden>
      <defs><clipPath id={clip}>{BODY}</clipPath></defs>
      <g className="nx-mascot__sky">
        <ellipse cx="94" cy="155" rx="15" ry="10" />
        <ellipse cx="146" cy="155" rx="15" ry="10" />
      </g>
      <g className="nx-mascot__arm nx-mascot__line" strokeWidth={line * 2}>{ARM}</g>
      <g className="nx-mascot__line" strokeWidth={line * 2}>{BODY}</g>
      <g className="nx-mascot__white">{BODY}</g>
      <ellipse className="nx-mascot__shade" clipPath={`url(#${clip})`} cx="120" cy="178" rx="124" ry="42" />
      <g className="nx-mascot__arm nx-mascot__white">{ARM}</g>
      <g ref={faceRef} className="nx-mascot__face">
        <g className="nx-mascot__cheeks">
          <ellipse cx="84" cy="114" rx="9" ry="5.5" />
          <ellipse cx="156" cy="114" rx="9" ry="5.5" />
        </g>
        <g ref={eyes} className="nx-mascot__eyes">
          {[100, 140].map((x) => (
            <g key={x}>
              <ellipse cx={x} cy="100" rx={7.5 * eye} ry={10 * eye} />
              <circle className="nx-mascot__white" cx={x + 2.6 * eye} cy={100 - 3.8 * eye} r={2.8 * eye} />
            </g>
          ))}
        </g>
        <path className="nx-mascot__ink nx-mascot__happy" strokeWidth="4.5" d="M92 103Q100 91 108 103M132 103Q140 91 148 103" />
        <path className="nx-mascot__ink nx-mascot__sleep" strokeWidth="4" d="M93 101Q100 107 107 101M133 101Q140 107 147 101" />
        <ellipse className="nx-mascot__o" cx="120" cy="116" rx="4" ry="4.5" />
        <path className="nx-mascot__ink nx-mascot__smile" strokeWidth={3.4 * eye} d="M112 113Q120 120 128 113" />
      </g>
      <g transform="translate(46 34)"><path className="nx-mascot__star nx-mascot__sky" d={STAR} /></g>
      <g transform="translate(196 30)"><path className="nx-mascot__star nx-mascot__peach" style={{ animationDelay: '300ms' }} d={STAR} /></g>
      <g transform="translate(218 62) scale(0.65)"><path className="nx-mascot__star nx-mascot__sky" style={{ animationDelay: '600ms' }} d={STAR} /></g>
    </svg>
  )
}
