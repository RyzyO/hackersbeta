// Passkey sign-in for admins. Firebase has no passkeys of its own, so this checks
// the passkey and signs a Firebase custom token. Runs on Cloudflare's free plan.
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from "@simplewebauthn/server";

const RP_ID = "hackerscup.live";
const ORIGINS = ["https://hackerscup.live", "https://www.hackerscup.live"];
const FIVE_MINUTES = 300000;
const IDENTITY = "https://identitytoolkit.googleapis.com/v1/accounts";

class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }
const refuse = (status, message) => { throw new Refused(status, message); };

const cors = origin => ({
  "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  Vary: "Origin",
});
const reply = (body, status, origin) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(origin) } });

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== "POST" || !ORIGINS.includes(origin)) return reply({ error: "Not allowed." }, 403, origin);
    // One store for everything, so a challenge can't be used twice.
    return env.STORE.get(env.STORE.idFromName("passkeys")).fetch(request);
  },
};

// ── Firebase, over its public REST API ──
async function google(env, method, body) {
  const res = await fetch(`${IDENTITY}:${method}?key=${env.FIREBASE_API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json", Referer: ORIGINS[0] + "/" }, body: JSON.stringify(body),
  });
  return res.ok ? res.json() : null;
}
async function isAdmin(env, uid, idToken) {
  const res = await fetch(`${env.DATABASE_URL}/admins/${encodeURIComponent(uid)}.json?auth=${encodeURIComponent(idToken)}`);
  return res.ok && (await res.json()) === true;
}
const b64url = data => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const encode = value => b64url(new TextEncoder().encode(JSON.stringify(value)));

/** The signed-in admin asking to change their passkeys. */
async function caller(env, request, { fresh = false } = {}) {
  const idToken = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
  if (!idToken) refuse(401, "Sign in first.");
  // Google checks the token's signature and expiry; only then is its content read.
  const user = (await google(env, "lookup", { idToken }))?.users?.[0];
  if (!user || user.disabled) refuse(401, "Sign in first.");
  if (!(await isAdmin(env, user.localId, idToken))) refuse(403, "Admins only.");
  const claims = JSON.parse(new TextDecoder().decode(fromB64url(idToken.split(".")[1])));
  if (fresh && Date.now() - claims.auth_time * 1000 > FIVE_MINUTES) refuse(412, "recent-sign-in");
  return { uid: user.localId, email: user.email || "", name: user.displayName || "" };
}

async function customToken(env, uid) {
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: account.client_email, sub: account.client_email, uid, claims: { passkey: true }, iat: now, exp: now + 3600,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
  })}`;
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, "")), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  return `${unsigned}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)))}`;
}

// ── The store ──
export class PasskeyStore {
  constructor(state, env) { this.storage = state.storage; this.env = env; }

  async saveChallenge(data) {
    // Clear out ones nobody finished.
    const old = [...(await this.storage.list({ prefix: "chal:", limit: 100 }))].filter(([, c]) => c.expires < Date.now());
    for (const [key] of old) await this.storage.delete(key);
    const id = crypto.randomUUID();
    await this.storage.put(`chal:${id}`, { ...data, expires: Date.now() + FIVE_MINUTES });
    return id;
  }
  /** Each challenge works once: it is removed as it is read. */
  async takeChallenge(id, type) {
    const key = `chal:${String(id)}`;
    const found = await this.storage.get(key);
    const mine = await this.storage.delete(key);
    if (!found || !mine || found.type !== type || found.expires < Date.now()) refuse(400, "That took too long. Try again.");
    return found;
  }
  async credentialsOf(uid) {
    return [...(await this.storage.list({ prefix: "cred:" }))].filter(([, c]) => c.uid === uid).map(([key, c]) => [key.slice(5), c]);
  }

  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    try {
      const data = await request.json().catch(() => ({}));
      const action = String(data.action || "");
      if (!Object.hasOwn(this.actions, action)) refuse(400, "Unknown action.");
      return reply(await this.actions[action].call(this, data, request), 200, origin);
    } catch (err) {
      if (err instanceof Refused) return reply({ error: err.message }, err.status, origin);
      console.error(err?.stack || err);
      return reply({ error: "Something went wrong on the passkey server." }, 500, origin);
    }
  }

  actions = {
    async list(_, request) {
      const { uid } = await caller(this.env, request);
      return (await this.credentialsOf(uid)).map(([id, c]) => ({ id, name: c.name, createdAt: c.createdAt, usedAt: c.usedAt || null }));
    },

    async registerOptions(_, request) {
      const me = await caller(this.env, request, { fresh: true });
      const options = await generateRegistrationOptions({
        rpName: "Hackers Cup", rpID: RP_ID,
        userName: me.email || me.uid, userDisplayName: me.name || me.email || "Admin",
        userID: new TextEncoder().encode(me.uid),
        attestationType: "none",
        excludeCredentials: (await this.credentialsOf(me.uid)).map(([id, c]) => ({ id, transports: c.transports })),
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      });
      return { options, challengeId: await this.saveChallenge({ type: "register", uid: me.uid, challenge: options.challenge }) };
    },

    async register({ challengeId, response, name }, request) {
      const { uid } = await caller(this.env, request, { fresh: true });
      const saved = await this.takeChallenge(challengeId, "register");
      if (saved.uid !== uid) refuse(403, "Start again.");
      let result;
      try {
        result = await verifyRegistrationResponse({ response, expectedChallenge: saved.challenge, expectedOrigin: ORIGINS, expectedRPID: RP_ID, requireUserVerification: true });
      } catch (err) { console.warn("register", err.message); }
      if (!result?.verified) refuse(400, "That passkey couldn't be checked.");
      const { credential } = result.registrationInfo;
      await this.storage.put(`cred:${credential.id}`, {
        uid, publicKey: b64url(credential.publicKey), counter: credential.counter,
        transports: response.response?.transports || [], name: String(name || "Passkey").slice(0, 60), createdAt: Date.now(),
      });
      return { ok: true };
    },

    async remove({ id }, request) {
      const { uid } = await caller(this.env, request, { fresh: true });
      if ((await this.storage.get(`cred:${String(id)}`))?.uid !== uid) refuse(404, "Unknown passkey.");
      await this.storage.delete(`cred:${id}`);
      return { ok: true };
    },

    async loginOptions() {
      const options = await generateAuthenticationOptions({ rpID: RP_ID, userVerification: "required" });
      return { options, challengeId: await this.saveChallenge({ type: "login", challenge: options.challenge }) };
    },

    async login({ challengeId, response }) {
      const saved = await this.takeChallenge(challengeId, "login");
      const stored = await this.storage.get(`cred:${String(response?.id)}`);
      if (!stored) refuse(403, "That passkey isn't set up here.");
      let result;
      try {
        result = await verifyAuthenticationResponse({
          response, expectedChallenge: saved.challenge, expectedOrigin: ORIGINS, expectedRPID: RP_ID, requireUserVerification: true,
          credential: { id: response.id, publicKey: fromB64url(stored.publicKey), counter: stored.counter, transports: stored.transports },
        });
      } catch (err) { console.warn("login", err.message); }
      if (!result?.verified) refuse(403, "That passkey didn't check out.");
      const token = await customToken(this.env, stored.uid);
      // Sign in as them once, here, to prove the account is enabled and still an admin.
      const session = await google(this.env, "signInWithCustomToken", { token, returnSecureToken: true });
      if (!session || !(await isAdmin(this.env, stored.uid, session.idToken))) refuse(403, "That account can't sign in here.");
      await this.storage.put(`cred:${response.id}`, { ...stored, counter: result.authenticationInfo.newCounter, usedAt: Date.now() });
      return { token };
    },
  };
}
