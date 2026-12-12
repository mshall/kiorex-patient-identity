import { describe, expect, it } from "vitest";
import { COUNTRY_CONFIG, COUNTRY_CONFIG_VERSION, COUNTRY_DIMENSIONS, activationBlockers, configMatchesAdapters, countryConfig, identityClaim, getCountryAdapter, listCountryAdapters } from "../src/index.js";

describe("versioned country configuration", () => {
  it("carries one version and covers every dimension for every country", () => {
    expect(COUNTRY_CONFIG_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    for (const c of Object.values(COUNTRY_CONFIG)) {
      expect(c.configVersion).toBe(COUNTRY_CONFIG_VERSION);
      expect(Object.keys(c.dimensions).sort()).toEqual([...COUNTRY_DIMENSIONS].sort());
    }
  });
  it("never reads scaffold support as verified identity", () => {
    for (const c of Object.values(COUNTRY_CONFIG)) expect(["none", "format-only"]).toContain(c.identityVerification);
    expect(countryConfig("SA")!.identityVerification).toBe("none");
    expect(countryConfig("AE")!.identityVerification).toBe("none");
    expect(identityClaim("SA")).toBe("length-checked-only");
    expect(identityClaim("AE")).toBe("length-checked-only");
    expect(identityClaim("EG")).toBe("format-checked");
    expect(identityClaim("FR")).toBe("unsupported");
    expect(identityClaim(null)).toBe("unsupported");
    // the Egyptian decoder states it does not verify the check digit
    expect(getCountryAdapter("EG")!.decodeNationalId!("29001011234567").checkDigitVerified).toBe(false);
  });
  it("keeps SA and AE inactive and blocked until people record legal, operational and technical validation", () => {
    for (const cc of ["SA", "AE"]) {
      const c = countryConfig(cc)!;
      expect(c.activation).toBe("inactive-scaffold");
      expect(c.requiresHumanValidation).toEqual(["legal", "operational", "technical"]);
      expect(activationBlockers(cc)).toEqual([...COUNTRY_DIMENSIONS]); // identity is only a scaffold, so nothing is implemented
      expect(activationBlockers(cc)).toContain("taxes");
      expect(activationBlockers(cc)).toContain("residency");
    }
    expect(activationBlockers("FR")).toEqual([...COUNTRY_DIMENSIONS]);
  });
  it("an adapter status cannot change without a configuration change (Egypt complete, SA and AE scaffold)", () => {
    expect(configMatchesAdapters()).toEqual([]);
    expect(listCountryAdapters().filter((a) => a.status === "scaffold").map((a) => a.country).sort()).toEqual(["AE", "SA"]);
  });
  it("Egypt is isolated: its entry is frozen and shares no state with another country", () => {
    expect(Object.isFrozen(COUNTRY_CONFIG)).toBe(true);
    expect(Object.isFrozen(COUNTRY_CONFIG.EG)).toBe(true);
    expect(COUNTRY_CONFIG.EG!.dimensions).not.toBe(COUNTRY_CONFIG.SA!.dimensions);
    expect(COUNTRY_CONFIG.SA!.dimensions).not.toBe(COUNTRY_CONFIG.AE!.dimensions);
    expect(Object.isFrozen(COUNTRY_CONFIG.SA!.dimensions)).toBe(true);
    expect(countryConfig("eg")!.country).toBe("EG");
  });
});
