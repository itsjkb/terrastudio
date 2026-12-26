import type { RegionIndexFile, RegionMetadata } from "@terrastudio/data";
import type { ErrorCode } from "./errors.js";
import type { RegionRefType } from "./schema.js";

export interface RegionLookup {
  readonly byIsoA2: Map<string, RegionMetadata>;
  readonly byIsoA3: Map<string, RegionMetadata>;
  readonly byAdm0A3: Map<string, RegionMetadata>;
  readonly byAlias: Map<string, RegionMetadata[]>;
}

const lookupCache = new WeakMap<RegionIndexFile, RegionLookup>();

export function buildRegionLookup(index: RegionIndexFile): RegionLookup {
  const cached = lookupCache.get(index);
  if (cached) return cached;

  const byIsoA2 = new Map<string, RegionMetadata>();
  const byIsoA3 = new Map<string, RegionMetadata>();
  const byAdm0A3 = new Map<string, RegionMetadata>();
  const byAlias = new Map<string, RegionMetadata[]>();

  for (const f of index.features) {
    if (f.isoA2) byIsoA2.set(f.isoA2.toUpperCase(), f);
    if (f.isoA3) byIsoA3.set(f.isoA3.toUpperCase(), f);
    byAdm0A3.set(f.adm0A3.toUpperCase(), f);

    const aliasCandidates = new Set<string>();
    if (f.name) aliasCandidates.add(f.name);
    if (f.formalName) aliasCandidates.add(f.formalName);
    if (Array.isArray(f.aliases)) {
      for (const a of f.aliases) {
        if (a && a.trim().length > 0) aliasCandidates.add(a);
      }
    }

    for (const raw of aliasCandidates) {
      const key = raw.trim().toUpperCase();
      if (!key) continue;
      const arr = byAlias.get(key) ?? [];
      if (!arr.includes(f)) arr.push(f);
      byAlias.set(key, arr);
    }
  }

  for (const arr of byAlias.values()) {
    arr.sort((a, b) => a.adm0A3.localeCompare(b.adm0A3));
  }

  const lookup: RegionLookup = { byIsoA2, byIsoA3, byAdm0A3, byAlias };
  lookupCache.set(index, lookup);
  return lookup;
}

export type ResolveRegionResult =
  | { ok: true; refLabel: string; region: RegionMetadata }
  | { ok: false; code: ErrorCode; message: string; hint?: string };

/**
 * Deterministic case-insensitive Admin-0 resolver per docs/v0-spec.md §7.1:
 * 1. ISO alpha-2 (with Natural Earth _eh fixes)
 * 2. ISO alpha-3 (with Natural Earth _eh fixes)
 * 3. Natural Earth ADM0_A3
 * 4. Exact alias table (English short/official names + maintained aliases; zero fuzzy matching)
 */
export function resolveRegionRef(
  ref: RegionRefType,
  index: RegionIndexFile,
  options?: { allowAliases?: boolean },
): ResolveRegionResult {
  const allowAliases = options?.allowAliases ?? true;
  const lookup = buildRegionLookup(index);

  if (typeof ref === "object") {
    if (ref.adminLevel === 1) {
      return {
        ok: false,
        code: "REGION_ADMIN_LEVEL_UNSUPPORTED",
        message: "Admin-1 region resolution is not supported in v0.",
        hint: "Use Admin-0 (adminLevel: 0 or omitted) in v0 scenes.",
      };
    }
    if (ref.iso) {
      const upper = ref.iso.trim().toUpperCase();
      const found =
        lookup.byIsoA2.get(upper) ?? lookup.byIsoA3.get(upper) ?? lookup.byAdm0A3.get(upper);
      if (found) return { ok: true, refLabel: ref.iso, region: found };
      return {
        ok: false,
        code: "REGION_UNKNOWN",
        message: `No Admin-0 feature matches ISO/ADM0_A3 code "${ref.iso}".`,
        hint: "Use a valid ISO 3166-1 alpha-2/alpha-3 code (e.g. CY, CYP) or Natural Earth ADM0_A3.",
      };
    }
    if (ref.alias) {
      if (!allowAliases) {
        return {
          ok: false,
          code: "REGION_UNKNOWN",
          message: `No Admin-0 feature matches "${ref.alias}" (alias resolution is disabled).`,
          hint: "Use an ISO 3166-1 alpha-2/alpha-3 code (e.g. CY, CYP) or ADM0_A3.",
        };
      }
      const key = ref.alias.trim().toUpperCase();
      const matches = lookup.byAlias.get(key) ?? [];
      if (matches.length === 1) return { ok: true, refLabel: ref.alias, region: matches[0] };
      if (matches.length > 1) {
        return {
          ok: false,
          code: "REGION_AMBIGUOUS",
          message: `Alias "${ref.alias}" matches multiple Admin-0 features: ${matches.map((m) => m.adm0A3).join(", ")}.`,
          hint: "Use an unambiguous ISO 3166-1 code or ADM0_A3.",
        };
      }
      return {
        ok: false,
        code: "REGION_UNKNOWN",
        message: `No Admin-0 feature matches alias "${ref.alias}".`,
        hint: "Use an ISO 3166-1 code (CY, CYP), ADM0_A3, or an exact known English name/alias.",
      };
    }
  }

  const raw = typeof ref === "string" ? ref : "";
  const upper = raw.trim().toUpperCase();

  // Order per §7.1: 1. ISO alpha-2, 2. ISO alpha-3, 3. ADM0_A3, 4. Exact alias table
  const direct =
    lookup.byIsoA2.get(upper) ?? lookup.byIsoA3.get(upper) ?? lookup.byAdm0A3.get(upper);
  if (direct) {
    return { ok: true, refLabel: raw, region: direct };
  }

  if (allowAliases) {
    const matches = lookup.byAlias.get(upper) ?? [];
    if (matches.length === 1) return { ok: true, refLabel: raw, region: matches[0] };
    if (matches.length > 1) {
      return {
        ok: false,
        code: "REGION_AMBIGUOUS",
        message: `Alias "${raw}" matches multiple Admin-0 features: ${matches.map((m) => m.adm0A3).join(", ")}.`,
        hint: "Use an unambiguous ISO 3166-1 code or ADM0_A3.",
      };
    }
  }

  return {
    ok: false,
    code: "REGION_UNKNOWN",
    message: `No Admin-0 feature matches "${raw}".`,
    hint: allowAliases
      ? "Use an ISO 3166-1 code (CY, CYP), ADM0_A3, or an exact known alias (e.g. Cyprus)."
      : "Use an ISO 3166-1 alpha-2/alpha-3 code (CY, CYP) or Natural Earth ADM0_A3.",
  };
}
