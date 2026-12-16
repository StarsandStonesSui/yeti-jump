/**
 * Writes the Move tests' signature vectors (amendment 8 §8.8.16).
 *
 *   pnpm badges:vectors
 *
 * The reasoning is all in `../src/vectors.ts`. This file is the hand on the
 * tap: it renders and writes, and says what it wrote.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildVectors, renderVectors } from "../src/vectors.js";

const OUT = fileURLToPath(new URL("../../../packages/badges/tests/vectors.move", import.meta.url));

const vectors = buildVectors();
writeFileSync(OUT, renderVectors(vectors), "utf8");
console.log(
  `cosmic-jump: wrote ${vectors.signatures.length} signature vectors and two public keys to`,
);
console.log(`  packages/badges/tests/vectors.move`);
console.log(`  key A ${vectors.keyA}`);
console.log(`  key B ${vectors.keyB}`);
