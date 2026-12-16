/**
 * A wallet's public profile page (amendment 8.5): `/yeti/player/0x…`.
 *
 * **Public and read-only.** No session, no invite code and nothing of the
 * reader's: anyone who follows a name off the leaderboard lands here and it
 * works. Nothing on this page writes anything anywhere.
 *
 * **The page holds no list of badges.** It draws the trophy cabinet the server
 * sends it, in the order it arrives, with the names, the pictures and the
 * words the server chose. That is what makes a slot a wallet has not earned
 * **absent from the markup** rather than hidden in it, and it is why nothing
 * about the secret badge can be found by reading this file or the bundle it is
 * built into (amendment 8.7.1).
 *
 * It is a client page rather than server-rendered HTML for the reason §8.5
 * gives: it is a public page in the Yeti look, sharing the landing page's
 * stylesheet and its header, and rendering it in the server would mean a
 * second place where that look lives.
 */
import { type YetiProfileResponse, type YetiTrophy, formatTime } from "@cosmic-jump/shared";
import { mountHeaderWallet, yetiApi } from "./yeti-header.js";
import { FAUCET_URL, HAS_FAUCET, MINT_MESSAGES, mintBadge } from "./yeti-mint.js";

const find = <T extends Element>(selector: string): T | null =>
  document.querySelector<T>(selector);

const api = yetiApi();

/**
 * Which wallet this page is about: the last part of the path.
 *
 * A path rather than a query, so the page can be linked, bookmarked and
 * shared (§8.5). Anything that is not an address is not asked about - the
 * server would refuse it, and asking would put a stranger's text in a URL.
 */
const addressOf = (path: string): string => {
  const last = decodeURIComponent(path.split("/").filter(Boolean).at(-1) ?? "");
  return /^0x[0-9a-f]{64}$/.test(last) ? last : "";
};

const address = addressOf(location.pathname);

const nameLine = find<HTMLElement>("#profile-name");
const addressLine = find<HTMLElement>("#profile-address");
const status = find<HTMLElement>("#profile-status");
const runsPanel = find<HTMLElement>("#profile-runs-panel");
const runsBody = find<HTMLTableSectionElement>("#profile-runs");
const noRuns = find<HTMLElement>("#profile-none");
const count = find<HTMLElement>("#profile-count");
const progressLine = find<HTMLElement>("#profile-progress-line");
const bar = find<HTMLElement>("#profile-bar");
const barFill = find<HTMLElement>("#profile-bar-fill");
const cabinet = find<HTMLElement>("#profile-trophies");

const say = (message: string): void => {
  if (status === null) return;
  status.textContent = message;
  status.hidden = message === "";
};

const shortDate = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/**
 * A costume's id as a person reads it: `lofi-the-yeti` is Lofi the Yeti.
 *
 * Both spellings: the ids in the game are `lofi_the_yeti` and the landing
 * page writes `lofi-the-yeti`, and a profile shows whichever the run carried.
 *
 * The id is what the run carries, and the client has no list of characters to
 * look one up in that is not a climb's own manifest. Tidying the id is honest
 * about that - it shows what was climbed in without pretending to know more.
 */
const characterName = (id: string): string =>
  id === ""
    ? "—"
    : id
        .split(/[-_]/)
        .map((word) => (word.length === 0 ? word : word[0]?.toUpperCase() + word.slice(1)))
        .join(" ");

const cell = (text: string, className = ""): HTMLTableCellElement => {
  const td = document.createElement("td");
  if (className !== "") td.className = className;
  td.textContent = text;
  return td;
};

const runRow = (run: YetiProfileResponse["top"][number], index: number): HTMLTableRowElement => {
  const row = document.createElement("tr");
  const rank = document.createElement("th");
  rank.scope = "row";
  rank.className = "board-rank";
  rank.textContent = String(index + 1);

  const watch = document.createElement("td");
  const link = document.createElement("a");
  // The game's own replay address, in this section (Phase 3J, decision F).
  link.href = `/yeti/play?watch=${encodeURIComponent(run.runId)}`;
  link.textContent = "Watch";
  watch.append(link);

  row.append(
    rank,
    cell(`${run.metres} m`, "board-height"),
    cell(formatTime(run.frames), "board-time"),
    cell(characterName(run.characterId)),
    cell(shortDate(run.at), "board-when"),
    watch,
  );
  if (run.summited) row.classList.add("is-summit");
  return row;
};

/**
 * One slot of the cabinet, drawn from what the server sent and nothing else.
 *
 * A locked slot says how it is earned and how far along this wallet is; an
 * earned one says what it is. Where there is a mint note it is shown as a
 * disabled button, because in Y1 minting is not open yet and a button that
 * did nothing without saying so would be worse than none.
 */
const trophyCard = (trophy: YetiTrophy): HTMLLIElement => {
  const item = document.createElement("li");
  item.className = `trophy is-${trophy.state}`;

  const art = document.createElement("img");
  art.src = trophy.art;
  art.alt = "";
  art.width = 120;
  art.height = 120;
  art.loading = "lazy";
  art.className = "trophy-art";
  // A picture that will not load is a worse slot than one with no picture:
  // the badge is still earned and the words still say what it is.
  art.addEventListener("error", () => {
    art.hidden = true;
  });

  const name = document.createElement("h3");
  name.textContent = trophy.name;

  const state = document.createElement("p");
  state.className = "trophy-state";
  state.textContent = trophy.state === "earned" ? "Earned" : "Locked";

  const how = document.createElement("p");
  how.className = "trophy-how";
  how.textContent = trophy.how;

  item.append(art, name, state, how);

  if (trophy.progress !== undefined && trophy.state === "locked") {
    const line = document.createElement("p");
    line.className = "trophy-progress";
    line.textContent = `${trophy.progress.have} of ${trophy.progress.need} runs`;
    const track = document.createElement("span");
    track.className = "profile-bar";
    const fill = document.createElement("span");
    fill.className = "profile-bar-fill";
    const share = Math.max(
      0,
      Math.min(100, Math.round((trophy.progress.have / trophy.progress.need) * 100)),
    );
    fill.style.width = `${share}%`;
    track.append(fill);
    item.append(line, track);
  }

  /**
   * The line under the slot, and - where the server says so - a live Mint
   * button (amendment 8 §8.8.10).
   *
   * **The words are the server's**, every one of them, which is what keeps
   * the secret badge out of this file and out of the bundle. The page knows
   * only whether there is a button to draw.
   */
  if (trophy.mintNote !== undefined) {
    const line = document.createElement("p");
    line.className = "trophy-mint-note";
    line.textContent = trophy.mintNote;
    item.append(line);
  }
  if (trophy.mintable === true) {
    const mint = document.createElement("button");
    mint.type = "button";
    mint.className = "pill pill-gold trophy-mint";
    mint.dataset.slot = trophy.slot;
    mint.textContent = "Mint";
    const status = document.createElement("p");
    status.className = "trophy-mint-status";
    status.setAttribute("role", "status");
    status.hidden = true;
    mint.addEventListener("click", () => void press(trophy.slot, mint, status));
    item.append(mint, status);
  }
  return item;
};

/**
 * One press of Mint.
 *
 * The button is disabled while the wallet is open, because a second press
 * would ask for a second note and a second signature for a badge the contract
 * allows once. Afterwards the whole cabinet is re-read **from the chain**, so
 * what the page shows is what the wallet holds rather than what the page
 * hoped.
 */
const press = async (
  slot: string,
  button: HTMLButtonElement,
  status: HTMLElement,
): Promise<void> => {
  if (button.disabled) return;
  button.disabled = true;
  const say = (message: string, link?: { href: string; text: string }): void => {
    status.replaceChildren(document.createTextNode(message));
    if (link !== undefined) {
      const anchor = document.createElement("a");
      anchor.href = link.href;
      anchor.rel = "noreferrer noopener";
      anchor.target = "_blank";
      anchor.textContent = link.text;
      status.append(" ", anchor);
    }
    status.hidden = false;
  };
  say(MINT_MESSAGES.working);
  const result = await mintBadge(api, slot, address).catch(() => ({
    outcome: "failed" as const,
    message: MINT_MESSAGES.failed,
  }));
  say(
    result.message,
    result.outcome === "noGas" && HAS_FAUCET ? { href: FAUCET_URL, text: "Open the faucet" } : undefined,
  );
  if (result.outcome === "done" || result.outcome === "already") {
    // The chain is the authority on what the wallet holds, so the cabinet is
    // re-read rather than guessed at.
    const fresh = await api.yetiRefresh().catch(() => null);
    if (fresh !== null) {
      draw(fresh);
      return;
    }
  }
  button.disabled = result.outcome === "done" || result.outcome === "already";
};

const draw = (profile: YetiProfileResponse): void => {
  if (nameLine !== null) nameLine.textContent = profile.name;
  if (addressLine !== null) addressLine.textContent = profile.address;
  document.title = `${profile.name} — Yeti Jump`;

  if (runsBody !== null && runsPanel !== null && noRuns !== null) {
    runsBody.replaceChildren(...profile.top.map(runRow));
    runsPanel.hidden = profile.top.length === 0;
    noRuns.hidden = profile.top.length > 0;
  }

  if (count !== null) count.textContent = String(profile.runs);

  /**
   * The progress towards the Yeti Climber badge, as a line and a bar
   * (§8.5), taken from the cabinet rather than worked out here: the number of
   * runs a badge needs is the server's to say.
   */
  const progress = profile.trophies.find(
    (trophy) => trophy.state === "locked" && trophy.progress !== undefined,
  )?.progress;
  if (progressLine !== null) {
    progressLine.textContent =
      progress === undefined
        ? ""
        : `${progress.have} of ${progress.need} runs towards the next badge`;
  }
  if (bar !== null && barFill !== null) {
    bar.hidden = progress === undefined;
    if (progress !== undefined) {
      barFill.style.width = `${Math.max(
        0,
        Math.min(100, Math.round((progress.have / progress.need) * 100)),
      )}%`;
    }
  }

  if (cabinet !== null) cabinet.replaceChildren(...profile.trophies.map(trophyCard));
};

const load = async (): Promise<void> => {
  if (address === "") {
    if (nameLine !== null) nameLine.textContent = "Not a wallet address";
    say("That address is not a Sui wallet address. Check the link and try again.");
    return;
  }
  say("Loading this climber…");
  const profile = await api.yetiProfile(address);
  if (profile === null) {
    if (nameLine !== null) nameLine.textContent = "Unavailable";
    say("This profile could not be loaded just now.");
    return;
  }
  say("");
  draw(profile);
};

void load();

/** The same header, the same session, on every Yeti page (amendment 8.4). */
mountHeaderWallet(api);
