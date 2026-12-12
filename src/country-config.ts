import { getCountryAdapter, type CountryCode } from "./countries.js";

/**
 * Versioned country configuration (Depth Master section 13).
 *
 * This is the SINGLE static statement of what this package may claim per country. It exists so that a scaffold adapter can never be read as
 * verified identity: no country here has `identityVerification: "government-verified"`, because this package never calls a government
 * service. Egypt is `format-only` (structure, real calendar date, governorate code; the check digit is NOT verified). SA and AE are `none`
 * beyond a generic length check. Activation of any market other than the Egypt pilot needs legal, operational and technical validation that
 * is recorded outside this package; `activation` here is never a switch, it is a statement. Egypt has its own entry and shares no mutable
 * state with any other country.
 *
 * Change rule: any edit to a country entry bumps `COUNTRY_CONFIG_VERSION` (date.sequence). A consumer that stores a decision made under a
 * configuration stores the version with it.
 */
export const COUNTRY_CONFIG_VERSION = "2026-12-12.1";

export type IdentityVerificationLevel = "none" | "format-only";
export type CountryActivation = "pilot-market" | "inactive-scaffold";
export type DimensionState = "implemented" | "scaffold" | "not-configured";

/** Every dimension a market needs before activation (the list in the 12 Dec 2026 Depth Master prompt, section 13). */
export const COUNTRY_DIMENSIONS = [
  "ids", "phones", "locales", "timeZones", "currencies", "addressFormats", "taxes", "invoiceRules", "insurers", "psps", "messaging",
  "verification", "licenses", "privacy", "retention", "residency", "hosting", "pricing",
] as const;
export type CountryDimension = (typeof COUNTRY_DIMENSIONS)[number];

export interface CountryConfigEntry {
  country: CountryCode;
  configVersion: string;
  /** Must equal the registered adapter's `status` (a test enforces it, so an adapter cannot be upgraded without editing this file). */
  adapterStatus: "complete" | "scaffold";
  identityVerification: IdentityVerificationLevel;
  activation: CountryActivation;
  /** Per dimension: what exists in code today. Anything not `implemented` blocks activation. */
  dimensions: Record<CountryDimension, DimensionState>;
  /** Validation that must be recorded by people before the market is activated. Never satisfied by this package. */
  requiresHumanValidation: readonly ("legal" | "operational" | "technical")[];
}

const all = (state: DimensionState, overrides: Partial<Record<CountryDimension, DimensionState>> = {}): Record<CountryDimension, DimensionState> =>
  Object.fromEntries(COUNTRY_DIMENSIONS.map((d) => [d, overrides[d] ?? state])) as Record<CountryDimension, DimensionState>;

// Egypt: identity-side dimensions are implemented in this package; the commercial and regulatory ones live in the products and platform, so
// this package states only what it owns and marks the rest not-configured rather than guessing.
const EG = all("not-configured", { ids: "implemented", phones: "implemented", addressFormats: "implemented", locales: "implemented" });
const scaffoldDims = () => Object.freeze(all("not-configured", { ids: "scaffold", phones: "scaffold", addressFormats: "scaffold" }));

export const COUNTRY_CONFIG: Readonly<Record<string, CountryConfigEntry>> = Object.freeze({
  EG: Object.freeze({ country: "EG", configVersion: COUNTRY_CONFIG_VERSION, adapterStatus: "complete", identityVerification: "format-only", activation: "pilot-market", dimensions: Object.freeze(EG), requiresHumanValidation: [] as const }),
  SA: Object.freeze({ country: "SA", configVersion: COUNTRY_CONFIG_VERSION, adapterStatus: "scaffold", identityVerification: "none", activation: "inactive-scaffold", dimensions: scaffoldDims(), requiresHumanValidation: ["legal", "operational", "technical"] as const }),
  AE: Object.freeze({ country: "AE", configVersion: COUNTRY_CONFIG_VERSION, adapterStatus: "scaffold", identityVerification: "none", activation: "inactive-scaffold", dimensions: scaffoldDims(), requiresHumanValidation: ["legal", "operational", "technical"] as const }),
});

/** The configuration for a country, or undefined. An unknown country is never guessed. */
export function countryConfig(cc: string | null | undefined): CountryConfigEntry | undefined {
  return cc ? COUNTRY_CONFIG[cc.toUpperCase()] : undefined;
}

/** What the UI or an API may say about the identity checks of a country. Never "verified" for any country in this package. */
export function identityClaim(cc: string | null | undefined): "format-checked" | "length-checked-only" | "unsupported" {
  const c = countryConfig(cc);
  if (!c) return "unsupported";
  return c.identityVerification === "format-only" ? "format-checked" : "length-checked-only";
}

/** Dimensions that still block activation of a country, in declaration order. Egypt returns its not-configured commercial dimensions too. */
export function activationBlockers(cc: string): CountryDimension[] {
  const c = countryConfig(cc);
  return c ? COUNTRY_DIMENSIONS.filter((d) => c.dimensions[d] !== "implemented") : [...COUNTRY_DIMENSIONS];
}

/** True when the live adapter registry and this configuration agree on every country: used by tests and by a startup self-check. */
export function configMatchesAdapters(): string[] {
  const problems: string[] = [];
  for (const entry of Object.values(COUNTRY_CONFIG)) {
    const a = getCountryAdapter(entry.country);
    if (!a) problems.push(`${entry.country}: no adapter registered`);
    else if (a.status !== entry.adapterStatus) problems.push(`${entry.country}: adapter status ${a.status} differs from configuration ${entry.adapterStatus}`);
  }
  return problems;
}
