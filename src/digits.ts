const ARABIC_INDIC_ZERO = 0x0660; // ٠
const EASTERN_ZERO = 0x06f0; // ۰

/** Converts Arabic-Indic (٠-٩) and Eastern/Persian (۰-۹) digits to ASCII 0-9. Every other character is untouched. */
export function toAsciiDigits(input: string): string {
  let out = "";
  for (const ch of input) {
    const c = ch.codePointAt(0)!;
    if (c >= ARABIC_INDIC_ZERO && c <= ARABIC_INDIC_ZERO + 9) out += String(c - ARABIC_INDIC_ZERO);
    else if (c >= EASTERN_ZERO && c <= EASTERN_ZERO + 9) out += String(c - EASTERN_ZERO);
    else out += ch;
  }
  return out;
}

/** ASCII digits only: converts Arabic/Persian digits first, then drops every non digit (spaces, dashes, plus, letters). */
export function stripNonDigits(input: string): string {
  return toAsciiDigits(input).replace(/\D+/g, "");
}
