// The Worker against a stand-in for Firebase and a software passkey: npm test
import crypto from "node:crypto";
import assert from "node:assert";
import worker, { PasskeyStore } from "../src/index.js";

let admins = { boss: true }, disabled = false;
const account = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = { DATABASE_URL: "https://db.test", FIREBASE_API_KEY: "k", FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: "sa@test", private_key: account.privateKey.export({ type: "pkcs8", format: "pem" }) }) };
const data = new Map();
const storage = {
  get: async k => data.get(k), put: async (k, v) => { data.set(k, v); }, delete: async k => data.delete(k),
  list: async ({ prefix }) => new Map([...data].filter(([k]) => k.startsWith(prefix))),
};
const store = new PasskeyStore({ storage }, env);
env.STORE = { idFromName: n => n, get: () => store };
const part = v => Buffer.from(JSON.stringify(v)).toString("base64url");
const idToken = (uid, age = 0) => `h.${part({ uid, auth_time: Date.now() / 1000 - age })}.s`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (url, init) => {
  if (url.startsWith("https://db.test")) return json(admins[url.match(/admins\/([^.]+)/)[1]] ?? null);
  const body = JSON.parse(init.body);
  if (url.includes(":lookup")) return json({ users: [{ localId: JSON.parse(Buffer.from(body.idToken.split(".")[1], "base64url")).uid, email: "a@example.com" }] });
  const [h, p, sig] = body.token.split(".");
  assert(crypto.verify("sha256", Buffer.from(`${h}.${p}`), account.publicKey, Buffer.from(sig, "base64url")), "token signature");
  return disabled ? json({}, 400) : json({ idToken: idToken(JSON.parse(Buffer.from(p, "base64url")).uid) });
};

const b64 = b => Buffer.from(b).toString("base64url"), sha = b => crypto.createHash("sha256").update(b).digest();
const head = (type, len) => len < 24 ? Buffer.from([type << 5 | len]) : len < 256 ? Buffer.from([type << 5 | 24, len]) : Buffer.from([type << 5 | 25, len >> 8, len & 255]);
const cbor = v => typeof v === "number" ? (v < 0 ? head(1, -1 - v) : head(0, v)) : typeof v === "string" ? Buffer.concat([head(3, v.length), Buffer.from(v)])
  : Buffer.isBuffer(v) ? Buffer.concat([head(2, v.length), v]) : Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
const keys = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }), jwk = keys.publicKey.export({ format: "jwk" }), credId = crypto.randomBytes(32);
const clientData = (type, challenge, origin = "https://hackerscup.live") => Buffer.from(JSON.stringify({ type, challenge, origin }));
const authData = (flags, count, extra = Buffer.alloc(0)) => { const c = Buffer.alloc(4); c.writeUInt32BE(count); return Buffer.concat([sha("hackerscup.live"), Buffer.from([flags]), c, extra]); };
function attestation(challenge) {
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
  const ad = authData(0x45, 0, Buffer.concat([Buffer.alloc(16), Buffer.from([0, 32]), credId, cose]));
  return { id: b64(credId), rawId: b64(credId), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(clientData("webauthn.create", challenge)), attestationObject: b64(cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", ad]]))), transports: ["internal"] } };
}
function assertion(challenge, { origin, flags = 0x05, count = 1 } = {}) {
  const cd = clientData("webauthn.get", challenge, origin), ad = authData(flags, count);
  return { id: b64(credId), rawId: b64(credId), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(cd), authenticatorData: b64(ad), signature: b64(crypto.sign("sha256", Buffer.concat([ad, sha(cd)]), keys.privateKey)) } };
}

const call = async (action, extra = {}, auth, origin = "https://hackerscup.live") => {
  const headers = { Origin: origin, ...(auth ? { Authorization: `Bearer ${auth}` } : {}) };
  const res = await worker.fetch(new Request("https://w.test", { method: "POST", headers, body: JSON.stringify({ action, ...extra }) }), env);
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(out.error), { code: res.status });
  return out;
};
const refuses = (p, code) => assert.rejects(p, e => e.code === code, String(code));
const signIn = async o => { const l = await call("loginOptions"); return call("login", { challengeId: l.challengeId, response: assertion(l.options.challenge, o) }); };
let passed = 0; const ok = () => passed++;
const me = () => idToken("boss");

await refuses(call("registerOptions"), 401); ok();
await refuses(call("registerOptions", {}, idToken("player")), 403); ok();
await refuses(call("registerOptions", {}, idToken("boss", 900)), 412); ok();
await refuses(call("toString"), 400); ok();
await refuses(call("loginOptions", {}, null, "https://evil.example"), 403); ok();

const r = await call("registerOptions", {}, me());
await call("register", { challengeId: r.challengeId, response: attestation(r.options.challenge), name: "Laptop" }, me()); ok();
assert.equal((await call("list", {}, me()))[0].name, "Laptop"); ok();

const claims = JSON.parse(Buffer.from((await signIn()).token.split(".")[1], "base64url"));
assert.deepEqual([claims.uid, claims.claims.passkey, claims.iss], ["boss", true, "sa@test"]); ok();
await refuses(signIn({ origin: "https://evil.example", count: 2 }), 403); ok();
await refuses(signIn({ flags: 0x01, count: 2 }), 403); ok(); // no fingerprint or PIN

const l = await call("loginOptions"), response = assertion(l.options.challenge, { count: 3 });
await call("login", { challengeId: l.challengeId, response }); ok();
await refuses(call("login", { challengeId: l.challengeId, response }), 400); ok(); // replay

disabled = true; await refuses(signIn({ count: 4 }), 403); disabled = false; ok();
admins = {}; await refuses(signIn({ count: 5 }), 403); admins = { boss: true }; ok();

await call("remove", { id: b64(credId) }, me()); await refuses(signIn({ count: 6 }), 403); ok();
console.log(passed, "checks passed");
