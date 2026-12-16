/** FNV-1a 32-bit. Integer only, so it transliterates without surprises. */

export const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;

export const fnv1aByte = (hash: number, byte: number): number =>
  Math.imul((hash ^ (byte & 0xff)) >>> 0, FNV_PRIME) >>> 0;

/** Folds a signed 32-bit value in, little-endian. */
export const fnv1aInt32 = (hash: number, value: number): number => {
  const v = value | 0;
  let h = hash;
  h = fnv1aByte(h, v & 0xff);
  h = fnv1aByte(h, (v >>> 8) & 0xff);
  h = fnv1aByte(h, (v >>> 16) & 0xff);
  h = fnv1aByte(h, (v >>> 24) & 0xff);
  return h;
};

export const fnv1aBytes = (hash: number, bytes: Uint8Array): number => {
  let h = hash;
  for (let i = 0; i < bytes.length; i += 1) h = fnv1aByte(h, bytes[i] as number);
  return h;
};
