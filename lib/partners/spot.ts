import { Partners } from "@orbs-network/spot-ui";

export function isSpotPartnerIdentifier(value: unknown): value is string {
  if (typeof value !== "string") return false;
  // Existing SDK identifiers can contain separators. Portal-issued IDs also support Unicode.
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value) ||
    (value.length <= 80 && /^[\p{L}\p{M}\p{N}]+$/u.test(value));
}

export function getActiveSpotPartner() {
  const name = process.env.NEXT_PARTNER || Partners.Launch;
  if (!isSpotPartnerIdentifier(name)) {
    throw new Error("NEXT_PARTNER must be a valid Spot partner identifier");
  }
  // The SDK accepts configured partner identifiers even before its enum is updated.
  return name as Partners;
}

// Spot switches any client with a setup ID to the launch partner.
export function getSpotSetup(partner: string): string | undefined {
  return partner === Partners.Launch ? process.env.NEXT_SETUP?.trim() || undefined : undefined;
}
