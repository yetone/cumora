/**
 * Option list for the per-computer engine model pickers (Settings and the agent editor).
 *
 * The catalog comes from the daemon on that computer (the only process that
 * knows which models its CLI login can actually reach), so the picker shows
 * real choices instead of asking the operator to type a vendor model id from
 * memory. A daemon that cannot enumerate (older build, custom endpoint) still
 * reports `supportsCustom`, and the picker keeps free-form entry for it.
 *
 * Only a catalog the daemon vouches for produces model rows. Two states do not:
 *
 * - `presets`: the engine never listed anything, so the ids are Cumora's
 *   compiled-in guesses about the account. Offering them means offering models
 *   the account may not run, each inheritable by every Agent — so they are not
 *   offered at all.
 * - `unverified`: a daemon that predates `trustedModels` reported a catalog
 *   after merging its presets into the provider's answer, while still labelling
 *   it `protocol`/`cli`. The tail is unvouched-for and indistinguishable from a
 *   real listing, so it is not offered either.
 *
 * Both fall back to "follow the default" plus custom entry, and the picker says
 * which of the two happened.
 *
 * Pure and React-free so the row rules can be pinned without rendering.
 */

/** Structural twin of the <Combobox> option, minus the component import. */
export interface ModelChoiceOption {
  value: string
  label: string
  hint?: string
  description?: string
  keywords?: string
}

export interface ModelChoiceCatalog {
  models: ReadonlyArray<{
    id: string
    label: string
    description?: string | null
    resolvedModel?: string | null
    recommendedFor?: ReadonlyArray<'big' | 'small'>
  }>
  /** Absent or null both mean "the engine names no default". */
  defaultModel?: string | null
  /** Display name for the engine's default when no selectable model id matches. */
  defaultModelLabel?: string | null
  defaultFastModel?: string | null
  /** How the daemon got this list. Absent on catalogs the app synthesises
   *  itself (a provider profile), which is why `catalogTrust` treats absent as
   *  reported rather than as a failure. */
  source?: 'protocol' | 'cli' | 'presets'
  /** Set by a daemon whose choices were explicitly configured or listed.
   *  Absent on daemons old enough to have merged their presets into a reported
   *  listing, which is the case `catalogTrust` calls `unverified`. */
  trustedModels?: boolean
  stale?: boolean
}

export type CatalogTrust = 'reported' | 'guessed' | 'unverified' | 'missing'

/**
 * How much the option list can be trusted, so the picker can say so.
 *
 * `presets` means the engine never actually listed anything — the daemon fell
 * back to ids compiled into Cumora. Those are guesses about the account, not
 * facts about it.
 *
 * `unverified` means the daemon claims a listing but does not vouch for it, so
 * it is one of the builds that appended its presets behind the provider's
 * answer. Both states offer no model rows: a model the account cannot run is a
 * runtime failure every Agent inherits, which is worse than an empty list.
 */
export function catalogTrust(catalog: ModelChoiceCatalog | undefined): CatalogTrust {
  if (!catalog) return 'missing'
  // No source at all: a profile catalog synthesised in the app, not a report.
  if (!catalog.source) return 'reported'
  // Vouched for beats how it was obtained — Claude's `opus`/`sonnet`/`haiku`
  // are aliases the CLI resolves, so the preset names models that exist even
  // when nothing was listed.
  if (catalog.trustedModels === true) return 'reported'
  return catalog.source === 'presets' ? 'guessed' : 'unverified'
}

function strip1mSuffix(label: string): string {
  return label.replace(/\s*(?:with\s+1m\s+context|\(1m\s+context\))\s*$/i, '').trim() || label
}

/**
 * Resolve a stored model id (such as `opus`, `opus[1m]`, or `haiku`) to the
 * display name reported by the computer's engine catalog. Returns `modelId`
 * unchanged when the catalog is unverified or has no richer label for it.
 */
export function resolveModelLabel(catalog: ModelChoiceCatalog | undefined, modelId: string): string {
  const trimmed = modelId.trim()
  if (!trimmed || catalogTrust(catalog) !== 'reported') return modelId
  const models = catalog?.models ?? []
  const lower = trimmed.toLowerCase()

  const exact = models.find((m) => m.id.toLowerCase() === lower)
  if (exact) return exact.label

  const byResolved = models.find((m) => m.resolvedModel?.toLowerCase() === lower)
  if (byResolved) return byResolved.label

  if (/\[1m\]$/i.test(trimmed)) {
    const base = trimmed.slice(0, -4).toLowerCase()
    const match = models.find((m) => m.id.toLowerCase() === base || m.resolvedModel?.toLowerCase() === base)
    if (match) return /\b1m\b/i.test(match.label) ? match.label : `${match.label} (1M context)`
  } else {
    const with1m = `${lower}[1m]`
    const match = models.find((m) => m.id.toLowerCase() === with1m || m.resolvedModel?.toLowerCase() === with1m)
    if (match) return strip1mSuffix(match.label)
  }

  return modelId
}

/** Display metadata for a saved model id that is not currently one of the
 * picker's rows (e.g. `opus[1m]` saved earlier on a Claude Code version that
 * now lists `opus`). Returns null when no richer label is known. */
export function resolveUnlistedModelOption(
  catalog: ModelChoiceCatalog | undefined,
  modelId: string,
): { label: string; hint: string } | null {
  const trimmed = modelId.trim()
  if (!trimmed) return null
  const label = resolveModelLabel(catalog, trimmed)
  return label !== trimmed ? { label, hint: trimmed } : null
}

/**
 * First row is the empty value — "no Cumora-side default" — hinted with the
 * model the engine would fall back to, so the operator can see what blank
 * actually means before choosing it.
 *
 * The hint is labelled as the *local* default on purpose: the catalog only
 * knows this computer's CLI settings, while the server may still apply a
 * deployment-level pin (`CUMORA_DEFAULT_*_MODEL`) that the app never sees.
 * Naming the model without naming where it came from would read as a promise
 * about which model actually runs.
 *
 * Nothing is quoted from a catalog we cannot vouch for — not the rows, and not
 * the default either: on an `unverified` catalog the fast default came from the
 * merged preset tail, so it names a model the account may not run.
 */
export function engineModelChoices(
  catalog: ModelChoiceCatalog | undefined,
  tier: 'big' | 'small',
  labels: {
    follow: string
    recommended: string
    localDefault: (model: string) => string
  },
): ModelChoiceOption[] {
  if (catalogTrust(catalog) !== 'reported') return [{ value: '', label: labels.follow }]
  const fallback = tier === 'big' ? catalog?.defaultModel : catalog?.defaultFastModel
  const fallbackLabel = fallback
    ? resolveModelLabel(catalog, fallback)
    : tier === 'big' ? (catalog?.defaultModelLabel ?? null) : null
  return [
    { value: '', label: labels.follow, hint: fallbackLabel ? labels.localDefault(fallbackLabel) : undefined },
    ...(catalog?.models ?? []).map((model) => ({
      value: model.id,
      label: model.label,
      hint: [
        model.label !== model.id ? model.id : null,
        model.recommendedFor?.includes(tier) ? labels.recommended : null,
      ].filter(Boolean).join(' · ') || undefined,
      ...(model.description ? { description: model.description } : {}),
      ...(model.resolvedModel && model.resolvedModel !== model.id ? { keywords: model.resolvedModel } : {}),
    })),
  ]
}
