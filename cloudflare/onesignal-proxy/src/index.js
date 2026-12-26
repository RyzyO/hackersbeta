import { jwtVerify, createRemoteJWKSet } from "jose";

const FIREBASE_PROJECT_ID = "hackers-cup";
const JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);

const ALLOWED_ORIGINS = new Set([
  "https://hackerscup.live",
  "http://localhost:5500",
  "http://127.0.0.1:5500",
  "http://localhost:5508",
  "http://127.0.0.1:5508",
]);

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  };
}

// Only people listed at admins/{uid} may send, or read delivery counts. The
// database answers this with the caller's own token, so no extra key is needed.
async function verifyAdmin(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  const idToken = authHeader.replace(/^Bearer\s+/i, "");
  if (!idToken) return false;
  try {
    const { payload } = await jwtVerify(idToken, JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });
    const response = await fetch(`${env.DATABASE_URL}/admins/${encodeURIComponent(payload.sub)}.json?auth=${encodeURIComponent(idToken)}`);
    return response.ok && !!(await response.json());
  } catch (err) {
    return false;
  }
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const headers = corsHeaders(origin);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    // Delivery-status lookup: GET /?id=<onesignal_notification_id>
    // Lets the admin page poll a sent notification's delivered/failed/errored counts
    // after OneSignal's pipeline has had time to catch up.
    if (request.method === "GET") {
      if (!(await verifyAdmin(request, env))) {
        return json({ error: "Only admins can do this" }, 401, headers);
      }
      const url = new URL(request.url);
      const notificationId = url.searchParams.get("id");
      if (!notificationId) {
        return json({ error: "Missing id query parameter" }, 400, headers);
      }
      const statusRes = await fetch(
        `https://api.onesignal.com/notifications/${encodeURIComponent(notificationId)}?app_id=${encodeURIComponent(env.ONESIGNAL_APP_ID)}`,
        { headers: { "Authorization": `Key ${env.ONESIGNAL_REST_API_KEY}` } }
      );
      const statusText = await statusRes.text();
      return new Response(statusText, {
        status: statusRes.status,
        headers: { ...headers, "Content-Type": "application/json" },
      });
    }

    if (request.method !== "POST") {
      return json({ error: "Method not allowed" }, 405, headers);
    }

    // Require a signed-in admin.
    if (!(await verifyAdmin(request, env))) {
      return json({ error: "Only admins can do this" }, 401, headers);
    }

    let payload;
    try {
      payload = await request.json();
    } catch (err) {
      return json({ error: "Invalid JSON body" }, 400, headers);
    }

    // app_id is fixed server-side so a caller can never redirect sends to a different app.
    payload.app_id = env.ONESIGNAL_APP_ID;

    const onesignalRes = await fetch("https://api.onesignal.com/notifications", {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Authorization": `Key ${env.ONESIGNAL_REST_API_KEY}`,
      },
      body: JSON.stringify(payload),
    });

    const text = await onesignalRes.text();
    return new Response(text, {
      status: onesignalRes.status,
      headers: { ...headers, "Content-Type": "application/json" },
    });
  },
};
