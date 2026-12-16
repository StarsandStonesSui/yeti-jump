/**
 * pnpm check:tiles (amendment 2 section 4.3)
 *
 * Every tiling layer must loop with no visible seam. This decodes each
 * delivered asset in a real browser - the thing that will decode it in play -
 * measures the join, and writes the seam region out for eyes to check.
 *
 * It always runs a self-test on a known-good and a known-broken tile first, so
 * a run reporting "no assets" can never be mistaken for a run that checked
 * nothing.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { parseManifest } from "../src/scene/manifest.js";
import { type SeamRows, seamReport } from "../src/scene/seam.js";

const sceneDir = fileURLToPath(new URL("../public/scene", import.meta.url));
const outDir = fileURLToPath(new URL("../../../artifacts/seams", import.meta.url));

interface Target {
  readonly name: string;
  readonly base64: string;
}

const collectTargets = (): Target[] => {
  const targets: Target[] = [];
  for (const file of readdirSync(sceneDir).filter((name) => name.endsWith(".json"))) {
    const manifest = parseManifest(JSON.parse(readFileSync(`${sceneDir}/${file}`, "utf8")), file);
    for (const layer of manifest.layers) {
      if (!layer.tile || layer.src === null) continue;
      try {
        targets.push({
          name: layer.src.replace(/[\/]/g, "_"),
          base64: readFileSync(`${sceneDir}/${layer.src}`).toString("base64"),
        });
      } catch {
        console.error(`missing asset: ${layer.src}, declared in ${file}`);
        process.exitCode = 1;
      }
    }
  }
  return targets;
};

const browser = await chromium.launch();
const page = await browser.newPage();
// tsx compiles with esbuild's keepNames, which references a __name helper.
// page.evaluate ships the function as source, so the helper has to exist there.
await page.addInitScript(() => {
  (globalThis as unknown as { __name: (fn: unknown) => unknown }).__name = (fn) => fn;
});
await page.goto("about:blank");

/** Decodes in the browser and hands back the four rows that define the join. */
const measure = async (base64: string): Promise<{ rows: SeamRows; strip: string; height: number }> =>
  page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(bitmap, 0, 0);
    const row = (y: number): number[] => [...ctx.getImageData(0, y, bitmap.width, 1).data];

    // The seam region: the bottom of one copy above the top of the next.
    const strip = document.createElement("canvas");
    strip.width = bitmap.width;
    strip.height = 64;
    const sctx = strip.getContext("2d");
    if (sctx) {
      sctx.drawImage(bitmap, 0, bitmap.height - 32, bitmap.width, 32, 0, 0, bitmap.width, 32);
      sctx.drawImage(bitmap, 0, 0, bitmap.width, 32, 0, 32, bitmap.width, 32);
    }

    return {
      rows: {
        first: row(0),
        second: row(1),
        last: row(bitmap.height - 1),
        penultimate: row(bitmap.height - 2),
      },
      strip: strip.toDataURL("image/png"),
      height: bitmap.height,
    };
  }, base64);

const writeStrip = (name: string, dataUrl: string): string => {
  mkdirSync(outDir, { recursive: true });
  const file = `${outDir}/${name.replace(/\.[a-z]+$/, "")}.png`;
  writeFileSync(file, Buffer.from(dataUrl.split(",")[1] ?? "", "base64"));
  return file;
};

/** A seamless tile and a deliberately broken one, so the tool proves itself. */
const selfTest = async (): Promise<void> => {
  const made = await page.evaluate(() => {
    const draw = (broken: boolean): string => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 256;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      for (let y = 0; y < canvas.height; y += 1) {
        const wave = Math.sin((y / canvas.height) * Math.PI * 2) * 40 + 120;
        ctx.fillStyle = `rgb(${wave}, ${wave}, ${wave})`;
        ctx.fillRect(0, y, canvas.width, 1);
      }
      if (broken) {
        ctx.fillStyle = "rgb(250, 250, 250)";
        ctx.fillRect(0, canvas.height - 6, canvas.width, 6);
      }
      return canvas.toDataURL("image/png");
    };
    return { good: draw(false), bad: draw(true) };
  });

  for (const [label, dataUrl, expected] of [
    ["seamless", made.good, true],
    ["broken", made.bad, false],
  ] as const) {
    const { rows } = await measure(dataUrl.split(",")[1] as string);
    const report = seamReport(rows);
    if (report.seamless !== expected) {
      console.error(`self-test failed: the ${label} fixture reported seamless=${report.seamless}`);
      await browser.close();
      process.exit(1);
    }
  }
  console.log("self-test passed: the checker accepts a clean loop and rejects a broken one");
};

await selfTest();

const targets = collectTargets();
if (targets.length === 0) {
  console.log("no tiling assets delivered yet; nothing further to check");
} else {
  let failures = 0;
  for (const target of targets) {
    const { rows, strip, height } = await measure(target.base64);
    const report = seamReport(rows);
    const file = writeStrip(target.name, strip);
    console.log(
      `${report.seamless ? "ok  " : "SEAM"} ${target.name} (${height}px): ` +
        `join ${report.joinDelta.toFixed(2)}, ` +
        `${report.ratio === Infinity ? "inf" : report.ratio.toFixed(2)}x surrounding -> ${file}`,
    );
    if (!report.seamless) failures += 1;
  }
  if (failures > 0) {
    console.error(`${failures} asset(s) have a visible seam`);
    process.exitCode = 1;
  }
}

await browser.close();
