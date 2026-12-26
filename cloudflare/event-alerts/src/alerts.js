// Works out which automatic alerts are due. No network in here, so it can be
// tested with `npm test`.

export const EVENT_ID = "HC27";
// Change these with the event each year (the app has the same in src/lib/event.ts).
export const DAYS = { thursday: "2027-08-05", friday: "2027-08-06", saturday: "2027-08-07", sunday: "2027-08-08" };
const OFFSET = "+10:00"; // Nelson Bay in August

const LEAD_MINUTES = 30;
/** How long after the reminder is due it can still go. Covers a missed run or two. */
const GRACE_MINUTES = 15;

/** "9:10", "9.10am", "0910" or "1:30 PM" as minutes after midnight, else null. */
export function teeMinutes(text) {
  const m = String(text ?? "").trim().toUpperCase().match(/^(\d{1,2})(?:[:.;,\-\s]?(\d{2}))?\s*(AM|PM|A|P)?\.?$/);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] || 0);
  if (hour > 23 || minute > 59) return null;
  const half = m[3]?.[0];
  if (half === "P" && hour < 12) hour += 12;
  if (half === "A" && hour === 12) hour = 0;
  // Nobody tees off at 1 in the morning.
  if (!half && hour >= 1 && hour <= 5) hour += 12;
  return hour * 60 + minute;
}

const at = (day, minutes) =>
  Date.parse(`${DAYS[day]}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00${OFFSET}`);

const clock = (minutes) => `${Math.floor(minutes / 60) % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${minutes < 720 ? "am" : "pm"}`;

/** A reminder for each group whose tee time is about half an hour away. */
export function teeAlerts(now, sheets) {
  const alerts = [];
  for (const day of ["friday", "saturday", "sunday"]) {
    for (const group of sheets?.[day] ?? []) {
      const minutes = teeMinutes(group.teeTime);
      const players = (group.players ?? []).filter(Boolean).sort();
      if (minutes === null || !players.length) continue;
      const due = at(day, minutes) - LEAD_MINUTES * 60_000;
      if (now < due || now >= due + GRACE_MINUTES * 60_000) continue;
      const from = group.hole ? ` from hole ${String(group.hole).replace(/^hole\s*/i, "")}` : "";
      alerts.push({
        // A changed time or group counts as a new reminder.
        key: `tee|${EVENT_ID}|${day}|${minutes}|${group.hole ?? ""}|${players.join(",")}`,
        players,
        title: `You tee off at ${clock(minutes)}`,
        body: `About half an hour to go${from}. Get your gear to the tee.`,
        url: "https://hackerscup.live/tee-times.html",
      });
    }
  }
  return alerts;
}

/** Which competition is being played now, if either. */
export function liveDay(now) {
  for (const day of ["saturday", "sunday"]) {
    if (now >= at(day, 8 * 60) && now < at(day, 18 * 60)) return day;
  }
  return null;
}

const names = (list) => (list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

/**
 * Saturday: who leads on points, once a few people are through nine.
 * Sunday: which team has the best nett score in the clubhouse.
 * One alert for each new leader, never one for each point they add.
 */
export function leaderAlerts(day, rows) {
  let pool;
  let best;
  if (day === "saturday") {
    pool = rows.filter((r) => r.thru >= 9);
    if (pool.length < 3) return [];
    best = Math.max(...pool.map((r) => r.points));
    pool = pool.filter((r) => r.points === best);
  } else {
    pool = rows.filter((r) => r.thru >= 14 && Number.isFinite(r.nett));
    if (!pool.length) return [];
    best = Math.min(...pool.map((r) => r.nett));
    pool = pool.filter((r) => r.nett === best);
  }
  // A big tie isn't news.
  if (pool.length > 3) return [];
  const leaders = pool.map((r) => r.name).sort();
  const shared = leaders.length > 1;
  return [
    {
      key: `lead|${EVENT_ID}|${day}|${leaders.join("|")}`,
      title: day === "saturday" ? (shared ? "Tie at the top" : "New leader") : "Best after 14",
      body:
        day === "saturday"
          ? `${names(leaders)} ${shared ? "share the lead" : "leads"} on ${best} points.`
          : `${names(leaders)} ${shared ? "share it" : "set the mark"} with a nett ${best} through 14 holes.`,
      url: `https://hackerscup.live/${day === "saturday" ? "liveSaturday" : "liveSunday"}.html`,
    },
  ];
}
