// Serves the leaderboards (see board.js), and every five minutes pushes
// tee-time and leaderboard alerts.
import { DAYS, leaderAlerts, liveDay, teeAlerts } from "./alerts.js";
import { asGviz, board, card, eventInfo, SOURCES } from "./board.js";

/** Alerts read the same board everyone else does, so they can't give it away. */
async function scores(day) {
  const { freeze, rows } = await board(day);
  if (freeze.reveal >= 0) return [];
  return rows.map((r) => ({ name: r.name, thru: r.thru, [day === "saturday" ? "points" : "nett"]: r.total }));
}

/** The same key always gives the same id, so OneSignal only sends it once. */
async function idFor(key) {
  const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function send(env, alert) {
  const who = alert.players ? { include_aliases: { external_id: alert.players }, target_channel: "push" } : { included_segments: ["All"] };
  const response = await fetch("https://api.onesignal.com/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Key ${env.ONESIGNAL_REST_API_KEY}` },
    body: JSON.stringify({
      app_id: env.ONESIGNAL_APP_ID,
      idempotency_key: await idFor(alert.key),
      headings: { en: alert.title },
      contents: { en: alert.body },
      url: alert.url,
      ...who,
    }),
  });
  console.log(response.status, alert.key, (await response.text()).slice(0, 200));
}

async function run(env, now) {
  // Nothing to do outside the event weekend.
  if (now < Date.parse(`${DAYS.friday}T00:00:00+10:00`) || now >= Date.parse(`${DAYS.sunday}T23:59:00+10:00`)) return;
  const day = liveDay(now);
  // One failing source mustn't stop the other.
  const found = await Promise.allSettled([
    eventInfo().then(({ teeSheets }) => teeAlerts(now, teeSheets)),
    day ? scores(day).then((rows) => leaderAlerts(day, rows)) : [],
  ]);
  for (const result of found) {
    if (result.status === "rejected") console.error(result.reason?.message ?? result.reason);
    else for (const alert of result.value) await send(env, alert);
  }
}

const reply = (body, type, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": type, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });

export default {
  // GET /board?day=saturday
  // GET /card?day=saturday&player=Name (add &format=gviz for the website)
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const day = url.searchParams.get("day");
    if (request.method !== "GET" || !Object.hasOwn(SOURCES, day ?? "")) return reply("Not found", "text/plain", 404);
    try {
      if (url.pathname === "/board") return reply(asGviz(await board(day, ctx)), "text/javascript");
      const player = url.searchParams.get("player");
      if (url.pathname === "/card" && player) {
        const { handicap, holes, table } = await card(day, player);
        if (url.searchParams.get("format") === "gviz") return reply(`google.visualization.Query.setResponse(${JSON.stringify({ status: "ok", table })});`, "text/javascript");
        return reply(JSON.stringify({ success: true, handicap, holes }), "application/json");
      }
      return reply("Not found", "text/plain", 404);
    } catch (error) {
      console.error(url.pathname, error.message);
      return reply("Scores are unavailable just now.", "text/plain", 502);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(run(env, event.scheduledTime));
  },
};
