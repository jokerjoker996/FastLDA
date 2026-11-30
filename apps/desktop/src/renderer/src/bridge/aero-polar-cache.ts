import type { AeroAirfoilPolarData, AeroResultData, AeroRunOptions, DocumentLike } from '@fastlda/ui'

const cache = new WeakMap<object, Map<string, Record<string, AeroAirfoilPolarData>>>()

function key(options: AeroRunOptions): string {
  return JSON.stringify({
    reynolds: options.polarReynolds ?? null,
    mach: options.polarMach ?? null,
    nCrit: options.polarNCrit ?? 9,
    rotorRpm: options.rotorRpm ?? {},
  })
}

export function withCachedPolars(document: DocumentLike, options: AeroRunOptions): AeroRunOptions {
  if (options.useAirfoilPolars === false || options.airfoilPolars) return options
  const polars = cache.get(document as object)?.get(key(options))
  return polars ? { ...options, airfoilPolars: polars } : options
}

export function cacheGeneratedPolars(document: DocumentLike, options: AeroRunOptions, result: AeroResultData): void {
  if (options.useAirfoilPolars === false || !result.airfoilPolars) return
  let entries = cache.get(document as object)
  if (!entries) {
    entries = new Map()
    cache.set(document as object, entries)
  }
  entries.set(key(options), result.airfoilPolars)
}
