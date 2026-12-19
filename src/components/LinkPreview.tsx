import { type ReactNode, useEffect, useState } from 'react'
import { http } from '@/api/client'
import { firstHttpUrlInMarkdown } from '@/lib/markdownUrls'

/**
 * Inline OG card rendered under a chat bubble when its body contains a URL.
 *
 * Only the FIRST URL in a message gets a card — Slack / iMessage default,
 * and the right one here too: chat messages with many links almost always
 * mean "here are some references", which doesn't need a card stack.
 *
 * Resolution flow:
 *   1. Module-scope `cache` keyed by URL — mounted/unmounted bubbles share
 *      the same fetched data so scrolling in/out of view never re-fetches.
 *   2. While loading, we render NOTHING (no skeleton). A skeleton would
 *      bloat the message height and pop in/out, which is more disruptive
 *      than a card that simply appears once it's ready.
 *   3. On success: card with image (if any) + site name + title +
 *      description, clickable to open the URL in a new tab.
 *   4. On failure / no useful metadata: render nothing so the bubble looks
 *      exactly like before the feature shipped.
 *
 * The server endpoint (/api/og) does its own Redis-backed caching with a
 * 7-day TTL; the in-memory cache here only avoids redundant work during
 * one session.
 */

interface OgData {
  url: string
  title?: string
  description?: string
  image?: string
  siteName?: string
  finalUrl?: string
  empty?: boolean
}

/** Module-scope cache. Plain Map is fine — entries are tiny and the page
 *  lifespan is short. Cleared on full reload. */
const cache = new Map<string, OgData | null>()
/** In-flight de-dupe: if the same URL appears 10 times in a transcript, we
 *  fire one request, not ten. The pending Promise resolves to the result
 *  the same way the cache entry would. */
const inflight = new Map<string, Promise<OgData | null>>()

async function fetchOg(url: string): Promise<OgData | null> {
  if (cache.has(url)) return cache.get(url) ?? null
  const existing = inflight.get(url)
  if (existing) return existing
  const p = (async () => {
    try {
      const data = await http<OgData>(`/og?url=${encodeURIComponent(url)}`)
      const useful = data && !data.empty && (data.title || data.image)
      const result = useful ? data : null
      cache.set(url, result)
      return result
    } catch {
      cache.set(url, null)
      return null
    } finally {
      inflight.delete(url)
    }
  })()
  inflight.set(url, p)
  return p
}

export function LinkPreview({ url }: { url: string }) {
  // Sync initial state from cache to avoid a one-frame flash when the
  // bubble re-mounts (e.g. virtualized list scrolls a row back into view).
  const [data, setData] = useState<OgData | null>(() => cache.get(url) ?? null)
  const [loaded, setLoaded] = useState(() => cache.has(url))

  useEffect(() => {
    if (cache.has(url)) {
      setData(cache.get(url) ?? null)
      setLoaded(true)
      return
    }
    let cancelled = false
    void fetchOg(url).then((d) => {
      if (cancelled) return
      setData(d)
      setLoaded(true)
    })
    return () => { cancelled = true }
  }, [url])

  // One fixed height for loading, the card and the host-only fallback, so the
  // row never moves inside the virtualized list when the fetch resolves.
  const wrap = (children: ReactNode) => <div className="nx-linkcard">{children}</div>

  if (!loaded) return wrap(null)

  if (!data || (!data.title && !data.image)) {
    let fallbackHost = ''
    try { fallbackHost = new URL(url).hostname.replace(/^www\./, '') } catch { /* keep empty */ }
    return wrap(
      <a href={url} target="_blank" rel="noopener noreferrer" className="nx-linkcard__link">
        <span className="nx-linkcard__host">{fallbackHost || url}</span>
      </a>,
    )
  }

  let host: string | null = null
  try { host = new URL(data.finalUrl ?? data.url).hostname.replace(/^www\./, '') } catch { /* keep null */ }

  return wrap(
    <a href={data.url} target="_blank" rel="noopener noreferrer" className="nx-linkcard__link">
      <span className="nx-linkcard__thumb" data-empty={!data.image || undefined}>
        {data.image && (
          <img
            src={data.image}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={(e) => {
              // A refused or missing image hides itself; the slot keeps the card's height.
              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
            }}
          />
        )}
      </span>
      <span className="nx-linkcard__text">
        {(data.siteName || host) && <span className="nx-linkcard__host">{data.siteName ?? host}</span>}
        {data.title && <b>{data.title}</b>}
        {data.description && <span>{data.description}</span>}
      </span>
    </a>,
  )
}

/** Pull the first http(s) URL out of a message body. Returns null when the
 *  body has no link; used by the bubble to decide whether to mount a
 *  LinkPreview at all. Uses the renderer's shared URL-boundary policy so the
 *  address we render is the same one we expand into a card. */
export function firstUrlInBody(body: string): string | null {
  return firstHttpUrlInMarkdown(body)
}
