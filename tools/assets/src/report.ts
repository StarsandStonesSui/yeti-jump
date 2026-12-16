/**
 * The report (amendment 3 section 8): artifacts/asset-report/index.html.
 *
 * This is what a person actually looks at, so it is written for a person. The
 * composite preview answers "does it work" better than any individual check,
 * and every problem says what to do next, including the sidecar key that
 * overrides it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { LAYER_DEFAULTS, LAYER_IDS, type LayerId } from "../../../packages/client/src/scene/manifest.js";
import { BAND_TABLE, BRIGHTEST_BACKGROUND, DARKEST_BACKGROUND, PLATFORM_SETS } from "./bands.js";
import type { RunResult } from "./build.js";
import type { Entry } from "./cache.js";
import type { Ledge } from "./checks.js";
import { type Finding, type Level, count } from "./findings.js";
import { PLAYER_BOX, SURFACE } from "./sprites.js";
import { BASE, PUBLIC, REPORT, SCENE, sceneFolder } from "./paths.js";

const esc = (value: unknown): string =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** Relative URL from the report to a file, with the output's hash to defeat caching. */
const url = (absolute: string, version = ""): string => {
  const path = relative(REPORT, absolute).replace(/\\/g, "/");
  return version ? `${path}?v=${version.slice(0, 10)}` : path;
};

const sceneUrl = (entry: Entry, src: string): string => {
  const digest = Object.entries(entry.outputs).find(([p]) => p.endsWith(src))?.[1] ?? "";
  return url(join(SCENE, src), digest);
};

const publicUrl = (entry: Entry, src: string): string => {
  const digest = Object.entries(entry.outputs).find(([p]) => p.endsWith(src))?.[1] ?? "";
  return url(join(PUBLIC, src), digest);
};

const badge = (level: Level): string => `<span class="badge ${level.toLowerCase()}">${level}</span>`;

const tally = (findings: readonly Finding[]): string => {
  const c = count(findings);
  return `<span class="tally"><span class="pass">${c.PASS} pass</span> · <span class="warn">${c.WARN} warn</span> · <span class="fail">${c.FAIL} fail</span></span>`;
};

const problems = (findings: readonly Finding[]): string => {
  const shown = findings.filter((f) => f.level !== "PASS");
  if (shown.length === 0) return `<p class="quiet">Nothing to fix.</p>`;
  // FAIL first, then WARN, then INFO: worst at the top, and the things that
  // are not problems at the bottom where they cannot be mistaken for them.
  const order: Record<string, number> = { FAIL: 0, WARN: 1, INFO: 2, PASS: 3 };
  const rows = shown
    .sort((a, b) => (order[a.level] ?? 3) - (order[b.level] ?? 3))
    .map(
      (f) => `<tr>
        <td>${badge(f.level)}</td>
        <td><code>${esc(f.file)}</code></td>
        <td>${esc(f.check)}</td>
        <td>${esc(f.value)}</td>
        <td>${esc(f.remedy ?? "")}${f.sidecar ? `<div class="sidecar">Override with <code>"${esc(f.sidecar)}"</code> in <code>&lt;file&gt;.override.json</code></div>` : ""}</td>
      </tr>`,
    )
    .join("");
  return `<div class="scroll"><table class="problems"><thead><tr><th></th><th>File</th><th>Check</th><th>Measured</th><th>What to do</th></tr></thead><tbody>${rows}</tbody></table></div>`;
};

const applied = (entries: readonly [string, Entry][]): string => {
  const items = entries.flatMap(([id, e]) => e.applied.map((a) => `<li><code>${esc(id)}</code> ${esc(a)}</li>`));
  return items.length ? `<details><summary>Overrides and automatic decisions (${items.length})</summary><ul class="applied">${items.join("")}</ul></details>` : "";
};

// --- Bands -------------------------------------------------------------------

const ledgeSvg = (ledges: readonly Ledge[], width: number, height: number): string =>
  ledges.length === 0
    ? ""
    : `<svg class="overlay" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${ledges
        .map((l) => `<line x1="${l.x0}" y1="${l.y + 2}" x2="${l.x1}" y2="${l.y + 2}" stroke="#ffb020" stroke-width="6"/>`)
        .join("")}</svg>`;

const layerCard = (id: string, entry: Entry): string => {
  const meta = entry.meta;
  const src = meta.src as string;
  const width = meta.width as number;
  const height = meta.height as number;
  const layer = meta.layer as LayerId;
  const image = sceneUrl(entry, src);
  const w = width / 2;
  const h = height / 2;
  const margin = meta.marginOverlay ? `<img class="overlay" src="overlays/${esc(meta.marginOverlay)}" alt="">` : "";
  const ledges = ledgeSvg((meta.ledges as Ledge[] | undefined) ?? [], width, height);
  const stacked = LAYER_DEFAULTS[layer].tile
    ? `<figure><div class="stack checker" style="width:${w}px;height:${h * 2}px;background-image:url('${image}');background-size:${w}px ${h}px"></div><figcaption>stacked twice: the join is halfway down</figcaption></figure>`
    : "";
  return `<div class="layer">
    <h4>${esc(layer)} <span class="quiet">${width}×${height}</span> ${tally(entry.findings)}</h4>
    <div class="row">
      <figure><div class="frame checker" style="width:${w}px;height:${h}px"><img src="${image}" width="${w}" height="${h}" alt="${esc(layer)}">${margin}${ledges}</div><figcaption>game size${meta.marginOverlay ? " · <span class='fail'>red: pixels in the margins</span>" : ""}${ledges ? " · <span class='warn'>amber: ledge candidates</span>" : ""}</figcaption></figure>
      ${stacked}
    </div>
    <p class="quiet"><code>${esc(id)}</code></p>
  </div>`;
};

/**
 * All layers in draw order at game scale, three stand-in platforms, and a
 * stand-in player on the eye line at 45% from the top - the view the art is
 * really judged by.
 */
const composite = (band: number, layers: Map<LayerId, Entry>): string => {
  const base = (BAND_TABLE[band] as { base: string; accent: string }).base;
  const accent = (BAND_TABLE[band] as { accent: string }).accent;
  const layer = (id: LayerId, zIndex: number): string => {
    const entry = layers.get(id);
    if (!entry) return "";
    const meta = entry.meta;
    const image = sceneUrl(entry, meta.src as string);
    const defaults = LAYER_DEFAULTS[id];
    const h = (meta.height as number) / 2;
    const repeat = defaults.tile ? "repeat-y" : "no-repeat";
    return `<div class="plane" style="z-index:${zIndex};opacity:${defaults.opacity};background-image:url('${image}');background-size:360px ${h}px;background-repeat:${repeat}"></div>`;
  };
  const platforms = [
    { x: 58, y: 420 },
    { x: 214, y: 340 },
    { x: 120, y: 250 },
  ]
    .map((p) => `<div class="platform" style="left:${p.x}px;top:${p.y}px;border-top-color:${accent}"></div>`)
    .join("");
  // The player's centre sits on the camera line, 288 px from the top.
  const player = `<div class="player" style="left:${180 - 14}px;top:${288 - 18}px"></div>`;
  return `<figure><div class="composite" style="background:${base}">
      ${layer("sky", 1)}${layer("far", 2)}${layer("mid", 3)}${layer("near", 4)}
      <div class="plane" style="z-index:5">${platforms}${player}</div>
      ${layer("fore", 6)}
      <div class="eyeline"></div>
    </div><figcaption>composite, game size · player on the eye line at 45%</figcaption></figure>`;
};

const bandSection = (band: number, entries: [string, Entry][], disk: readonly Finding[]): string => {
  const table = BAND_TABLE[band] as { name: string; base: string; accent: string; platformSet: string | null };
  const layers = new Map<LayerId, Entry>();
  const cards: string[] = [];
  for (const id of LAYER_IDS) {
    const hit = entries.find(([, e]) => e.asset.kind === "layer" && e.asset.layer === id && !e.failed);
    if (hit) {
      layers.set(id, hit[1]);
      cards.push(layerCard(hit[0], hit[1]));
    }
  }
  const props = entries.filter(([, e]) => e.asset.kind === "prop" && !e.failed);
  const missing = LAYER_IDS.filter((id) => !layers.has(id));
  const findings = [...entries.flatMap(([, e]) => e.findings), ...disk];
  const propCards = props
    .map(([id, e]) => `<figure><div class="checker"><img src="${sceneUrl(e, e.meta.src as string)}" width="${(e.meta.width as number) / 2}" alt=""></div><figcaption><code>${esc(id)}</code> ${e.meta.width}×${e.meta.height}</figcaption></figure>`)
    .join("");
  return `<section id="band-${band + 1}">
    <h2><span class="swatch" style="background:${table.base}"></span><span class="swatch" style="background:${table.accent}"></span>
      b${String(band + 1).padStart(2, "0")} ${esc(table.name)} ${tally(findings)}</h2>
    ${missing.length ? `<p class="quiet">Not supplied, drawn as flat colour: ${missing.join(", ")}.</p>` : ""}
    <div class="row">${layers.size ? composite(band, layers) : ""}<div class="grow">${problems(findings)}${applied(entries)}</div></div>
    ${cards.join("")}
    ${propCards ? `<h3>Props</h3><div class="row">${propCards}</div>` : ""}
  </section>`;
};

// --- Platforms, player, crown ------------------------------------------------

const platformCard = (id: string, entry: Entry): string => {
  const meta = entry.meta;
  const src = meta.src as string;
  const image = sceneUrl(entry, src);
  const sprite = meta.sprite as string;
  if (sprite === "chunks") {
    const frames = (meta.frames as Array<{ x: number; y: number; w: number; h: number }>) ?? [];
    return `<figure><div class="checker inline"><img class="px" src="${image}" alt=""><svg class="overlay">${frames
      .map((f) => `<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" fill="none" stroke="#5ce8b0"/>`)
      .join("")}</svg></div><figcaption>chunks · ${meta.fragments} fragments</figcaption></figure>`;
  }
  if (sprite === "spring") {
    return `<figure><div class="checker inline"><img class="px" src="${image}" width="128" height="128" alt=""></div><figcaption>spring, 2×</figcaption></figure>`;
  }
  const trim = meta.trim as { x: number; y: number; width: number; height: number };
  const raw = url(join(BASE, id));
  const rawScale = 240 / trim.width;
  return `<figure><div class="checker inline" style="width:320px;height:144px">
      <img class="px" src="${image}" width="320" height="144" alt="">
      <svg class="overlay" viewBox="0 0 160 72"><rect x="${SURFACE.x0}" y="${SURFACE.y}" width="${SURFACE.width}" height="${SURFACE.bottom - SURFACE.y}" fill="none" stroke="#ff4040" stroke-width="0.6"/><line x1="0" x2="160" y1="${SURFACE.y}" y2="${SURFACE.y}" stroke="#5ce8b0" stroke-width="0.4" stroke-dasharray="2 1"/></svg>
    </div>
    <div class="rawview" style="width:240px;height:${trim.height * rawScale}px;background-image:url('${raw}');background-size:${(meta.trim as { width: number }).width * rawScale}px auto;background-position:0 0">
      <svg class="overlay" viewBox="0 0 ${trim.width} ${trim.height}" preserveAspectRatio="none"><line x1="0" x2="${trim.width}" y1="${(meta.surfaceRowRaw as number) - trim.y}" y2="${(meta.surfaceRowRaw as number) - trim.y}" stroke="#5ce8b0" stroke-width="${Math.max(1, trim.width / 240)}"/></svg>
    </div>
    <figcaption>${esc(sprite)} · red: collision box · green: detected surface (raw row ${meta.surfaceRowRaw}) · ${tally(entry.findings)}</figcaption></figure>`;
};

const playerCard = (id: string, entry: Entry): string => {
  const image = publicUrl(entry, entry.meta.src as string);
  const box = `<svg class="overlay" viewBox="0 0 80 104"><rect x="${PLAYER_BOX.x0}" y="${PLAYER_BOX.y0}" width="${PLAYER_BOX.x1 - PLAYER_BOX.x0}" height="${PLAYER_BOX.y1 - PLAYER_BOX.y0}" fill="none" stroke="#ff4040" stroke-width="0.5"/></svg>`;
  const at = (bg: string, scale: number, mirrored = false): string =>
    `<div class="inline" style="background:${bg};width:${80 * scale}px;height:${104 * scale}px"><img class="px" src="${image}" width="${80 * scale}" height="${104 * scale}" style="${mirrored ? "transform:scaleX(-1)" : ""}" alt="">${scale > 1 ? box : ""}</div>`;
  return `<div class="row">
    <figure>${at(DARKEST_BACKGROUND, 0.5)}<figcaption>game size</figcaption></figure>
    <figure>${at(DARKEST_BACKGROUND, 4)}<figcaption>4× on ${DARKEST_BACKGROUND} · red: collision box</figcaption></figure>
    <figure>${at(BRIGHTEST_BACKGROUND, 4)}<figcaption>4× on ${BRIGHTEST_BACKGROUND}</figcaption></figure>
    <figure>${at(BRIGHTEST_BACKGROUND, 4, true)}<figcaption>mirrored</figcaption></figure>
  </div><p class="quiet"><code>${esc(id)}</code> · master <code>${esc(entry.meta.master)}</code></p>`;
};

// --- Page --------------------------------------------------------------------

const STYLE = `
:root{color-scheme:dark;--bg:#0d0f13;--panel:#161a21;--line:#262c36;--text:#e6e8ec;--quiet:#8b93a1;--pass:#4fcf8a;--warn:#ffb020;--fail:#ff5a5a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1500px;margin:0 auto;padding:24px 16px 80px}h1{font-weight:600;margin:0 0 4px}h2{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:48px 0 12px;padding-top:16px;border-top:1px solid var(--line)}
h3{margin:24px 0 8px}h4{margin:20px 0 8px;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
code{font:12px ui-monospace,Consolas,monospace;color:#c8d0dc}.quiet{color:var(--quiet)}
.pass{color:var(--pass)}.warn{color:var(--warn)}.fail{color:var(--fail)}.tally{font-size:13px;font-weight:400}
.badge{display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:700;letter-spacing:.04em}.badge.pass{background:#12351f;color:var(--pass)}.badge.warn{background:#3d2c05;color:var(--warn)}.badge.fail{background:#3e1212;color:var(--fail)}
.row{display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start}.grow{flex:1;min-width:320px}figure{margin:0}figcaption{color:var(--quiet);font-size:12px;margin-top:6px;max-width:360px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}th{color:var(--quiet);font-weight:500}
.sidecar{color:var(--quiet);margin-top:4px}.summary{display:flex;gap:24px;flex-wrap:wrap;background:var(--panel);padding:16px;border-radius:8px;margin:16px 0}
.summary b{font-size:28px;display:block}.swatch{width:16px;height:16px;border-radius:3px;display:inline-block;border:1px solid #0006}
.checker{background-color:#2a2f38;background-image:linear-gradient(45deg,#353b46 25%,transparent 25%,transparent 75%,#353b46 75%),linear-gradient(45deg,#353b46 25%,transparent 25%,transparent 75%,#353b46 75%);background-size:16px 16px;background-position:0 0,8px 8px}
.stack.checker{background-repeat:repeat-y}.frame,.inline,.rawview{position:relative}.inline{display:inline-block}.frame img,.inline img{display:block}
.overlay{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}.px{image-rendering:pixelated}.rawview{background-repeat:no-repeat;margin-top:8px;outline:1px solid var(--line)}
.composite{position:relative;width:360px;height:640px;overflow:hidden;border-radius:6px;outline:1px solid var(--line)}.plane{position:absolute;inset:0;background-position:0 0}
.platform{position:absolute;width:62px;height:12px;background:#1c1f24;border-top:2px solid}.player{position:absolute;width:28px;height:36px;background:#f2e9de;border-radius:3px}
.eyeline{position:absolute;left:0;right:0;top:288px;border-top:1px dashed #ffffff55;z-index:9}
ul.applied{margin:6px 0;padding-left:18px;color:var(--quiet)}nav a{color:var(--text);margin-right:12px}
`;

export const writeReport = (result: RunResult): string => {
  const entries = Object.entries(result.state.entries);
  const all = [...result.discovery.findings, ...entries.flatMap(([, e]) => e.findings), ...result.disk];
  const totals = count(all);

  const bands = BAND_TABLE.filter((b) => entries.some(([, e]) => (e.asset.kind === "layer" || e.asset.kind === "prop") && e.asset.band === b.index)).map((b) =>
    bandSection(
      b.index,
      entries.filter(([, e]) => (e.asset.kind === "layer" || e.asset.kind === "prop") && e.asset.band === b.index),
      result.disk.filter((f) => f.file.endsWith(`${sceneFolder(b.index)}.json`)),
    ),
  );

  const sets = PLATFORM_SETS.map((set) => {
    const mine = entries.filter(([, e]) => e.asset.kind === "platform" && e.asset.set === set);
    if (mine.length === 0) return "";
    const cards = mine.filter(([, e]) => !e.failed).map(([id, e]) => platformCard(id, e)).join("");
    return `<section id="set-${set}"><h2>Platforms: ${set} ${tally(mine.flatMap(([, e]) => e.findings))}</h2>${problems(mine.flatMap(([, e]) => e.findings))}${applied(mine)}<div class="row">${cards}</div></section>`;
  }).join("");

  const players = entries.filter(([, e]) => e.asset.kind === "player");
  const player = players.length
    ? `<section id="player"><h2>Player ${tally(players.flatMap(([, e]) => e.findings))}</h2>${problems(players.flatMap(([, e]) => e.findings))}${applied(players)}${players
        .filter(([, e]) => !e.failed)
        .map(([id, e]) => `<h3>${esc((e.asset as { pose: string }).pose)}</h3>${playerCard(id, e)}`)
        .join("")}</section>`
    : "";

  const crowns = entries.filter(([, e]) => e.asset.kind === "crown");
  const crown = crowns.length
    ? `<section id="crown"><h2>Crown ${tally(crowns.flatMap(([, e]) => e.findings))}</h2>${problems(crowns.flatMap(([, e]) => e.findings))}${crowns
        .filter(([, e]) => !e.failed)
        .map(([, e]) => `<div class="checker inline"><img src="${publicUrl(e, e.meta.src as string)}" width="192" height="192" alt=""></div>`)
        .join("")}</section>`
    : "";

  const nav = [
    ...BAND_TABLE.filter((b) => bands.some((s) => s.includes(`id="band-${b.index + 1}"`))).map((b) => `<a href="#band-${b.index + 1}">b${String(b.index + 1).padStart(2, "0")}</a>`),
    ...PLATFORM_SETS.filter((s) => sets.includes(`id="set-${s}"`)).map((s) => `<a href="#set-${s}">${s}</a>`),
    ...(player ? [`<a href="#player">player</a>`] : []),
    ...(crown ? [`<a href="#crown">crown</a>`] : []),
  ].join("");

  const empty = entries.length === 0
    ? `<p>No raw art found. Drop files into <code>assets/raw/</code> as described in amendment 3 section 1, then run <code>pnpm assets:build</code>.</p>`
    : "";

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cosmic Jump asset report</title><style>${STYLE}</style></head><body><main>
<h1>Cosmic Jump asset report</h1>
<p class="quiet">${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC · ${result.processed.length} processed, ${result.skipped.length} unchanged</p>
<div class="summary"><div><b class="pass">${totals.PASS}</b>pass</div><div><b class="warn">${totals.WARN}</b>warn</div><div><b class="fail">${totals.FAIL}</b>fail</div></div>
<nav>${nav}</nav>
${empty}
${result.discovery.findings.length ? `<section><h2>Input ${tally(result.discovery.findings)}</h2>${problems(result.discovery.findings)}</section>` : ""}
${bands.join("")}${sets}${player}${crown}
</main></body></html>`;

  mkdirSync(REPORT, { recursive: true });
  const path = join(REPORT, "index.html");
  writeFileSync(path, html);
  return path;
};
