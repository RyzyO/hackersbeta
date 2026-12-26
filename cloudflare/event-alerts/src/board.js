// The surprise finish. Every board reads from here instead of the score sheets.
// Until an admin reveals the results, nobody is shown more than the first
// CUTOFF holes a player finished, wherever on the course they started.
import { EVENT_ID } from "./alerts.js";

export const CUTOFF = 14;
const BOARD_SECONDS = 20;

export const SOURCES = {
  saturday: {
    sheet: "1CDMsKXv-CuxnYcJMipyo5GEsIHdtFmRSwXlq1jaKvdc",
    gid: "1050788739",
    script: "https://script.google.com/macros/s/AKfycbxiD0a5Kg37Tff-jGjMOEKIfa87k2-55xVAifv-IVe_AK6wVyn83YtCn7BNrNuRqa0N/exec",
    columns: { rank: 1, name: 2, total: 3, front: 4, back: 5, thru: 6 },
  },
  sunday: {
    sheet: "1iEhni0WQo2CsHQ_W4IGQdg2XVJ1jW4yQoD3cv8Ljz2E",
    gid: "1009821126",
    script: "https://script.google.com/macros/s/AKfycbxiNjoHLPx8_Kk-RSLS5_OtLv-dSC7JpaTM_lp5_yTTJE5op9TSTmjRTvuzyKUevhll/exec",
    columns: { rank: 1, name: 2, gross: 3, thru: 4, handicap: 5, total: 6, front: 7, back: 8 },
  },
};

/** The first holes this player finished, in the order they played them. */
export function firstHoles(holes, startHole = 1, count = CUTOFF) {
  const scored = holes.filter((h) => h.currentScore !== null && h.currentScore !== "" && h.currentScore !== undefined);
  const after = (h) => (h.hole - startHole + 18) % 18;
  return [...scored].sort((a, b) => after(a) - after(b)).slice(0, count);
}

/** What the board may show for someone who is past the cut-off. */
export function frozenTotal(day, card, startHole, handicap) {
  const seen = firstHoles(card, startHole);
  if (day === "saturday") return seen.reduce((sum, h) => sum + (Number(h.points) || 0), 0);
  const gross = seen.reduce((sum, h) => sum + Number(h.currentScore), 0);
  return Math.round((gross - ((Number(handicap) || 0) * seen.length) / 18) * 10) / 10;
}

/**
 * Turns the sheet's rows into what may be shown.
 * rows: [{ cells, name, thru, total }], cells being the sheet's own values.
 * frozen: name -> total at the cut-off. reveal: -1 or undefined while secret,
 * otherwise how many places at the top are still being held back.
 */
export function publicRows(day, rows, frozen, reveal) {
  const columns = SOURCES[day].columns;
  const revealed = Number.isInteger(reveal) && reveal >= 0;
  const shown = rows.map((row) => {
    // Nothing past the last board column goes out: the sheets repeat ranks there.
    const cells = row.cells.slice(0, 11);
    let total = row.total;
    if (!revealed && row.thru > CUTOFF) {
      total = frozen.get(row.name) ?? null;
      cells[columns.total] = total;
      for (const key of ["front", "back", "gross"]) if (key in columns) cells[columns[key]] = null;
    }
    return { ...row, cells, total };
  });

  // Places are worked out again from what is being shown.
  const started = shown.filter((r) => r.thru > 0 && Number.isFinite(r.total));
  for (const row of shown) {
    const ahead = started.filter((o) => (day === "saturday" ? o.total > row.total : o.total < row.total)).length;
    row.rank = started.includes(row) ? ahead + 1 : null;
    row.cells[columns.rank] = row.rank;
  }
  const order = (r) => r.rank ?? 1000;
  return shown.sort((a, b) => order(a) - order(b)).filter((r) => !revealed || r.rank === null || r.rank > reveal);
}

/** Firestore's typed JSON back to plain values. */
function plain(value) {
  if (!value) return null;
  if ("mapValue" in value) return Object.fromEntries(Object.entries(value.mapValue.fields ?? {}).map(([k, v]) => [k, plain(v)]));
  if ("arrayValue" in value) return (value.arrayValue.values ?? []).map(plain);
  if ("integerValue" in value) return Number(value.integerValue);
  return Object.values(value)[0];
}

export async function eventInfo() {
  const url = `https://firestore.googleapis.com/v1/projects/hackers-cup/databases/(default)/documents/eventYears/${EVENT_ID}?mask.fieldPaths=teeSheets&mask.fieldPaths=reveal`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Event: ${response.status}`);
  const fields = (await response.json()).fields ?? {};
  return { teeSheets: plain(fields.teeSheets) ?? {}, reveal: plain(fields.reveal) ?? {} };
}

async function gviz(sheet, query) {
  const response = await fetch(`https://docs.google.com/spreadsheets/d/${sheet}/gviz/tq?tqx=out:json&${query}`);
  const match = (await response.text()).match(/google\.visualization\.Query\.setResponse\(([\s\S]*)\);/);
  if (!match) throw new Error("Unexpected sheet response");
  return JSON.parse(match[1]).table;
}

// Names don't change over a weekend. Only a few are looked up each time, to
// stay inside the Worker's limit on requests.
const names = new Map();
async function namesFor(uids) {
  const missing = uids.filter((uid) => !names.has(uid)).slice(0, 25);
  await Promise.all(
    missing.map(async (uid) => {
      const response = await fetch(`https://hackers-cup-default-rtdb.firebaseio.com/users/${encodeURIComponent(uid)}/displayName.json`);
      if (response.ok) names.set(uid, (await response.json()) ?? "");
    }),
  );
}

const tidy = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** The hole this player (or team) teed off from, from the tee sheet. */
export async function startHoles(groups) {
  await namesFor([...new Set((groups ?? []).flatMap((g) => g.players ?? []))]);
  return (name) => {
    const group = (groups ?? []).find((g) => (g.players ?? []).some((uid) => names.get(uid) && tidy(name).includes(tidy(names.get(uid)))));
    const hole = parseInt(String(group?.hole ?? "").replace(/\D+/g, ""), 10);
    return hole >= 1 && hole <= 18 ? hole : 1;
  };
}

// A card only needs reading again when the player's line on the sheet changes.
const cards = new Map();

async function frozenTotals(day, rows, start) {
  const frozen = new Map();
  const needed = [];
  for (const row of rows) {
    if (row.thru <= CUTOFF) continue;
    const stamp = `${row.thru}|${row.total}|${start(row.name)}`;
    const held = cards.get(`${day}|${row.name}`);
    if (held?.stamp === stamp) frozen.set(row.name, held.total);
    else needed.push({ row, stamp });
  }
  const batches = [];
  for (let i = 0; i < needed.length; i += 10) batches.push(needed.slice(i, i + 10));
  await Promise.all(
    batches.map(async (batch) => {
      try {
        const sheets = batch.map((n) => n.row.name).join("|");
        const response = await fetch(`${SOURCES[day].script}?action=getHolesBatch&sheets=${encodeURIComponent(sheets)}`);
        const results = (await response.json()).results ?? {};
        for (const { row, stamp } of batch) {
          const result = results[row.name];
          if (!result?.success) continue;
          const total = frozenTotal(day, result.holes, start(row.name), row.handicap);
          cards.set(`${day}|${row.name}`, { stamp, total });
          frozen.set(row.name, total);
        }
      } catch (error) {
        // Their total stays blank. It is never replaced by the real one.
        console.error("Cards:", error.message);
      }
    }),
  );
  return frozen;
}

export async function buildBoard(day) {
  const source = SOURCES[day];
  const [table, event] = await Promise.all([gviz(source.sheet, `gid=${source.gid}`), eventInfo()]);
  const c = source.columns;
  const rows = (table.rows ?? [])
    .map((r) => (r.c ?? []).map((cell) => cell?.v ?? null))
    .filter((cells) => cells[c.name])
    .map((cells) => {
      const total = parseFloat(cells[c.total]);
      return { cells, name: cells[c.name], thru: parseInt(cells[c.thru], 10) || 0, total: Number.isFinite(total) ? total : NaN, handicap: cells[c.handicap] };
    });
  const reveal = event.reveal[day];
  const secret = !(Number.isInteger(reveal) && reveal >= 0);
  const frozen = secret ? await frozenTotals(day, rows, await startHoles(event.teeSheets[day])) : new Map();
  return {
    freeze: { cutoff: CUTOFF, reveal: secret ? -1 : reveal },
    cols: (table.cols ?? []).slice(0, 11),
    rows: publicRows(day, rows, frozen, reveal),
  };
}

const boards = new Map();

/** The same board for everyone asking within a few seconds. */
export function board(day, ctx) {
  const held = boards.get(day) ?? { at: 0 };
  if (!held.pending && Date.now() - held.at > BOARD_SECONDS * 1000) {
    held.pending = buildBoard(day)
      .then((value) => Object.assign(held, { value, at: Date.now() }).value)
      .finally(() => (held.pending = null));
    held.pending.catch(() => {});
    ctx?.waitUntil(held.pending.catch(() => {}));
    boards.set(day, held);
  }
  // A board from a few seconds ago beats a wait.
  return held.value ? Promise.resolve(held.value) : held.pending;
}

/** The board in the shape Google's sheets answer with, so pages need no new parser. */
export function asGviz({ freeze, cols, rows }) {
  const table = { cols, rows: rows.map((r) => ({ c: r.cells.map((v) => (v === null || v === undefined ? null : { v })) })) };
  return `google.visualization.Query.setResponse(${JSON.stringify({ status: "ok", freeze, table })});`;
}

// Saturday's handicaps are on their own tab: names third, handicap fourth.
async function satHandicap(name) {
  const table = await gviz(SOURCES.saturday.sheet, "gid=836199421");
  const row = (table.rows ?? []).find((r) => tidy(r.c?.[2]?.v) === tidy(name));
  return row?.c?.[3]?.v ?? null;
}

async function wipedHoles(day, name) {
  const sheet = encodeURIComponent(name.replace(/[.#$/[\]]/g, "_"));
  const response = await fetch(`https://hackers-cup-default-rtdb.firebaseio.com/wipes/${EVENT_ID}/${day}/${sheet}.json`);
  const value = response.ok ? await response.json() : null;
  return Object.fromEntries(Object.entries(value ?? {}).filter(([, on]) => on));
}

// Score, par, hole and handicap. The other columns carry running totals.
const CARD_COLUMNS = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 17]);

/** One player's card, with everything after the cut-off blanked. */
export async function card(day, name) {
  const source = SOURCES[day];
  const [table, event] = await Promise.all([gviz(source.sheet, `sheet=${encodeURIComponent(name)}`), eventInfo()]);
  const rows = (table.rows ?? []).map((r) => (r.c ?? []).map((cell) => cell?.v ?? null));
  // Google hands back the first tab when a name doesn't match.
  if (tidy(rows[0]?.[2]) !== tidy(name)) throw new Error("No scorecard");
  const holes = rows
    .filter((cells) => cells[4] >= 1)
    .map((cells) => ({ rowIndex: 0, hole: cells[4], par: cells[5], currentScore: cells[8], points: day === "saturday" ? cells[12] : null, cells }));
  const secret = !(Number.isInteger(event.reveal[day]) && event.reveal[day] === 0);
  const start = secret ? (await startHoles(event.teeSheets[day]))(name) : 1;
  const seen = new Set(secret ? firstHoles(holes, start).map((h) => h.hole) : holes.map((h) => h.hole));
  for (const cells of rows) {
    cells.forEach((_, i) => {
      if (!CARD_COLUMNS.has(i)) cells[i] = null;
    });
    // Anything that isn't a hole could be a total.
    if (!(cells[4] >= 1)) cells[8] = cells[12] = null;
  }
  for (const h of holes) {
    if (!seen.has(h.hole)) {
      h.cells[8] = h.cells[12] = null;
      h.currentScore = h.points = null;
    }
  }
  // A picked-up ball is saved as 9. The website shows the cell's text, "P".
  const picked = await wipedHoles(day, name);
  const wiped = new Set(holes.filter((h) => picked[h.hole] && Number(h.cells[8]) === 9).map((h) => h.cells));
  return {
    handicap: day === "saturday" ? await satHandicap(name) : rows[0]?.[10] ?? null,
    holes: holes.map(({ cells, ...h }) => h),
    table: { cols: table.cols, rows: rows.map((cells) => ({ c: cells.map((v, i) => (v === null ? null : i === 8 && wiped.has(cells) ? { v, f: "P" } : { v })) })) },
  };
}
