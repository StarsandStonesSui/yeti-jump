/**
 * The landing page's only script (Phase 3J, decision E).
 *
 * The page is finished HTML: it reads, scrolls and plays without this file.
 * The one thing it cannot know in advance is whether the owner has filled in
 * a community link yet, so that - and nothing else - is done here.
 *
 * The settings live in one file at the top of the repository,
 * `site.settings.json`, which is copied into the build and fetched from
 * `/site.settings.json`. While a setting is empty the row keeps the design's
 * "Link coming soon"; once it is filled the same row becomes a link, in
 * place, with no jump.
 *
 * **Nothing here trusts the file.** It is edited by hand by somebody who is
 * not a programmer, so a value that is not a plain web address, or a contact
 * that is not a plain email address, is ignored rather than written into the
 * page.
 */

interface SiteSettings {
  readonly community?: {
    readonly x?: string;
    readonly discord?: string;
    readonly telegram?: string;
  };
  readonly partnerEmail?: string;
}

/** A web address we are willing to send a reader to. */
const webAddress = (value: unknown): string | null => {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const url = new URL(value.trim());
    // http and https only: a `javascript:` or `data:` address in a settings
    // file would be a script running on the page.
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
};

/** A plain email address. Deliberately strict and deliberately simple. */
const emailAddress = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(trimmed) ? trimmed : null;
};

const fillCommunity = (settings: SiteSettings): void => {
  for (const row of document.querySelectorAll<HTMLElement>("[data-community]")) {
    const key = row.dataset["community"] as "x" | "discord" | "telegram" | undefined;
    if (key === undefined) continue;
    const href = webAddress(settings.community?.[key]);
    if (href === null) continue;

    const name = row.querySelector(".link-name")?.textContent ?? key;
    const link = document.createElement("a");
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";

    const label = document.createElement("span");
    label.className = "link-name";
    label.textContent = name;

    const state = document.createElement("span");
    state.className = "link-state";
    state.textContent = "Open";

    link.append(label, state);
    row.replaceChildren(link);
    row.classList.add("is-live");
  }
};

const fillPartner = (settings: SiteSettings): void => {
  const holder = document.querySelector<HTMLElement>("[data-partner]");
  if (holder === null) return;
  const email = emailAddress(settings.partnerEmail);
  if (email === null) return;

  const link = document.createElement("a");
  link.className = "pill pill-ink";
  // `href` is built from the validated address, never from the raw string.
  link.href = `mailto:${encodeURIComponent(email).replace(/%40/g, "@")}`;
  link.textContent = "Email us about a collab";
  holder.replaceChildren(link);
};

const load = async (): Promise<void> => {
  try {
    const response = await fetch("/site.settings.json", { cache: "no-cache" });
    if (!response.ok) return;
    const settings = (await response.json()) as SiteSettings;
    fillCommunity(settings);
    fillPartner(settings);
  } catch {
    // No settings, a typo in the file, or no network: the page keeps the
    // "coming soon" rows it was served with, which is the honest answer.
  }
};

void load();
