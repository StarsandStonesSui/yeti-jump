/**
 * The Yeti leaderboard on the Yeti landing page (amendment 8.4), and the
 * Connect wallet button beside it in the header.
 *
 * **Imported by `yeti.html` and by nothing else.** Cosmic Jump's landing page
 * loads `landing.ts` alone and carries none of this: no board, no API client,
 * no wallet code. That is the whole reason this is a second module rather than
 * a branch inside the first one.
 *
 * **The page still reads with no JavaScript** (Phase 3J, decision E). The
 * board's markup is served `hidden` with a line beside it saying where the
 * board is; this file is what swaps them round. With no script the band keeps
 * the words it was served with and the link into the game, which is what it
 * has today.
 *
 * **Nothing here needs a wallet.** Every row, every tab and every link works
 * for a visitor who has never heard of Sui (§8.1.5); the Connect button is for
 * the one thing that does need one, which is climbing.
 */
import {
  type YetiBoardEntry,
  type YetiBoardResponse,
  type YetiBoardWindow,
  formatTime,
} from "@cosmic-jump/shared";
import { mountHeaderWallet, yetiApi } from "./yeti-header.js";

/** The three tabs, in the order the amendment asks for them. */
const WINDOWS: readonly { id: YetiBoardWindow; label: string }[] = [
  { id: "all", label: "All time" },
  { id: "month", label: "This month" },
  { id: "day", label: "Today" },
];

/** What an empty board says, per window. */
const EMPTY: Record<YetiBoardWindow, string> = {
  all: "No climbs yet. The first verified climb takes the top of this board.",
  month: "No climbs this month yet.",
  day: "No climbs today yet - the all-time board is the one that is never empty.",
};

const find = <T extends Element>(selector: string): T | null =>
  document.querySelector<T>(selector);

const api = yetiApi();

/* ----------------------------------------------------------- the board */

const live = find<HTMLElement>("#board-live");
const fallback = find<HTMLElement>("#board-fallback");
const status = find<HTMLElement>("#board-status");

/** Each window's rows, once fetched. A tab is then a swap, not a request. */
const held = new Map<YetiBoardWindow, YetiBoardResponse>();
let showing: YetiBoardWindow = "all";

/**
 * A date a reader recognises, in their own timezone.
 *
 * The board's own day is Brisbane's (amendment 1), which is what the month and
 * day windows are cut on; this is only how a row's date is printed.
 */
const shortDate = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * One row. Every value is set as **text**, never as markup: a name comes from
 * a public registry over the network and an address comes off the wire, and
 * neither is this page's to trust (amendment 8.3).
 */
const rowFor = (entry: YetiBoardEntry): HTMLTableRowElement => {
  const row = document.createElement("tr");

  const rank = document.createElement("th");
  rank.scope = "row";
  rank.className = "board-rank";
  rank.textContent = String(entry.rank);

  const who = document.createElement("td");
  who.className = "board-who";
  const link = document.createElement("a");
  // The profile page (amendment 8.5). A path, so it can be linked, shared and
  // bookmarked; built from the address, with nothing of this page in it.
  link.href = `/yeti/player/${encodeURIComponent(entry.address)}`;
  link.textContent = entry.name;
  if (!entry.named) link.classList.add("is-address");
  link.title = entry.address;
  who.append(link);

  const height = document.createElement("td");
  height.className = "board-height";
  height.textContent = `${entry.metres} m`;

  const time = document.createElement("td");
  time.className = "board-time";
  time.textContent = formatTime(entry.frames);

  const when = document.createElement("td");
  when.className = "board-when";
  when.textContent = shortDate(entry.at);

  row.append(rank, who, height, time, when);
  if (entry.summited) row.classList.add("is-summit");
  return row;
};

const paint = (window: YetiBoardWindow): void => {
  const panel = find<HTMLElement>(`#board-panel-${window}`);
  const body = find<HTMLTableSectionElement>(`#board-rows-${window}`);
  const note = find<HTMLElement>(`#board-note-${window}`);
  if (panel === null || body === null || note === null) return;

  const board = held.get(window);
  if (board === undefined) return;
  body.replaceChildren(...board.entries.map(rowFor));
  const empty = board.entries.length === 0;
  note.textContent = empty ? EMPTY[window] : "";
  note.hidden = !empty;
  panel.dataset["state"] = empty ? "empty" : "rows";
};

const say = (window: YetiBoardWindow, message: string): void => {
  // Only ever about the tab the reader is looking at.
  if (status === null || showing !== window) return;
  status.textContent = message;
  status.hidden = message === "";
};

const load = async (window: YetiBoardWindow): Promise<void> => {
  if (held.has(window)) {
    paint(window);
    say(window, "");
    return;
  }
  say(window, "Loading the leaderboard…");
  const board = await api.yetiBoard(window);
  if (board === null) {
    // A server that cannot be reached is a thing to say, not a thing to crash
    // over: the page keeps working and the tabs keep switching.
    say(window, "The leaderboard could not be loaded just now.");
    return;
  }
  held.set(window, board);
  say(window, "");
  paint(window);
};

const select = (window: YetiBoardWindow): void => {
  showing = window;
  for (const { id } of WINDOWS) {
    const tab = find<HTMLButtonElement>(`#board-tab-${id}`);
    const panel = find<HTMLElement>(`#board-panel-${id}`);
    if (tab !== null) {
      tab.setAttribute("aria-selected", id === window ? "true" : "false");
      // Only the selected tab is in the tab order; the arrow keys move
      // between them, which is what a tab list is for.
      tab.tabIndex = id === window ? 0 : -1;
    }
    if (panel !== null) panel.hidden = id !== window;
  }
  void load(window);
};

const wireTabs = (): void => {
  for (const [index, { id }] of WINDOWS.entries()) {
    const tab = find<HTMLButtonElement>(`#board-tab-${id}`);
    if (tab === null) continue;
    tab.addEventListener("click", () => select(id));
    tab.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (step === 0) return;
      event.preventDefault();
      const next = WINDOWS[(index + step + WINDOWS.length) % WINDOWS.length];
      if (next === undefined) return;
      select(next.id);
      find<HTMLButtonElement>(`#board-tab-${next.id}`)?.focus();
    });
  }
};

if (live !== null) {
  live.hidden = false;
  if (fallback !== null) fallback.hidden = true;
  wireTabs();
  select("all");
}

/* --------------------------------------- Connect wallet, in the header */

/**
 * The header's button (amendment 8.4), shared with the profile page.
 *
 * Signing in re-reads the board, because a session is what tells the server
 * which row is the reader's own. Nothing on the board is hidden from a visitor
 * without one.
 */
mountHeaderWallet(api, {
  onSession: () => {
    held.clear();
    void load(showing);
  },
});
