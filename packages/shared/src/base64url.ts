/**
 * base64url over Uint8Array, hand-rolled so the browser and Node run the same
 * code. Buffer and atob differ in their handling of padding and of invalid
 * input, and a tape that decodes differently on the two sides is exactly the
 * bug this project exists to avoid.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i += 1) table[ALPHABET.charCodeAt(i)] = i;
  return table;
})();

export const toBase64Url = (bytes: Uint8Array): string => {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = ((bytes[i] as number) << 16) | ((bytes[i + 1] as number) << 8) | (bytes[i + 2] as number);
    out += ALPHABET[(n >>> 18) & 63];
    out += ALPHABET[(n >>> 12) & 63];
    out += ALPHABET[(n >>> 6) & 63];
    out += ALPHABET[n & 63];
  }
  const left = bytes.length - i;
  if (left === 1) {
    const n = (bytes[i] as number) << 16;
    out += ALPHABET[(n >>> 18) & 63];
    out += ALPHABET[(n >>> 12) & 63];
  } else if (left === 2) {
    const n = ((bytes[i] as number) << 16) | ((bytes[i + 1] as number) << 8);
    out += ALPHABET[(n >>> 18) & 63];
    out += ALPHABET[(n >>> 12) & 63];
    out += ALPHABET[(n >>> 6) & 63];
  }
  return out;
};

export const fromBase64Url = (text: string): Uint8Array => {
  const remainder = text.length % 4;
  if (remainder === 1) throw new Error("base64url: truncated input");

  const full = Math.floor(text.length / 4);
  const size = full * 3 + (remainder === 2 ? 1 : remainder === 3 ? 2 : 0);
  const bytes = new Uint8Array(size);

  let value = 0;
  let bits = 0;
  let out = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const digit = code < 128 ? (LOOKUP[code] as number) : -1;
    if (digit < 0) throw new Error("base64url: invalid character");
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[out] = (value >>> bits) & 0xff;
      out += 1;
    }
  }
  return bytes;
};
