// Passkeys and Google Authenticator codes for admin sign-in.
import {
  getAuth, signInWithCustomToken, reauthenticateWithCredential, EmailAuthProvider, sendEmailVerification,
  multiFactor, getMultiFactorResolver, TotpMultiFactorGenerator
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
// The Cloudflare Worker in cloudflare/passkeys.
const PASSKEY_URL = "https://hackerscup-passkeys.rileyoakes701.workers.dev";

export const passkeysSupported = () => !!window.PublicKeyCredential && !!navigator.credentials;

async function call(app, action, data = {}) {
  const headers = { "Content-Type": "application/json" };
  const user = getAuth(app).currentUser;
  if (user) headers.Authorization = `Bearer ${await user.getIdToken(true)}`;
  const off = () => Object.assign(new Error("Passkeys aren't switched on yet, or the server can't be reached."), { passkey: true });
  const res = await fetch(PASSKEY_URL, { method: "POST", headers, body: JSON.stringify({ action, ...data }) }).catch(() => { throw off(); });
  const out = await res.json().catch(() => { throw off(); });
  if (!res.ok) throw Object.assign(new Error(out.error || "That didn't work."), { passkey: true });
  return out;
}

// The server speaks base64url text; the browser wants bytes.
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const text = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const withBytes = list => (list || []).map(c => ({ ...c, id: bytes(c.id) }));

export async function signInWithPasskey(app, auth) {
  const { options, challengeId } = await call(app, "loginOptions");
  const c = await navigator.credentials.get({ publicKey: { ...options, challenge: bytes(options.challenge), allowCredentials: withBytes(options.allowCredentials) } });
  const r = c.response;
  const { token } = await call(app, "login", { challengeId, response: {
    id: c.id, rawId: text(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults(),
    response: { clientDataJSON: text(r.clientDataJSON), authenticatorData: text(r.authenticatorData), signature: text(r.signature), userHandle: r.userHandle ? text(r.userHandle) : undefined }
  } });
  return signInWithCustomToken(auth, token);
}

export async function addPasskey(app, name) {
  const { options, challengeId } = await call(app, "registerOptions");
  const c = await navigator.credentials.create({ publicKey: {
    ...options, challenge: bytes(options.challenge), user: { ...options.user, id: bytes(options.user.id) }, excludeCredentials: withBytes(options.excludeCredentials)
  } });
  await call(app, "register", { challengeId, name, response: {
    id: c.id, rawId: text(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults(),
    response: { clientDataJSON: text(c.response.clientDataJSON), attestationObject: text(c.response.attestationObject), transports: c.response.getTransports?.() || [] }
  } });
}
export const listPasskeys = app => call(app, "list");
export const removePasskey = (app, id) => call(app, "remove", { id });

/** Finishes a sign-in that stopped at auth/multi-factor-auth-required. */
export async function finishWithCode(auth, error, code) {
  const resolver = getMultiFactorResolver(auth, error);
  const factor = resolver.hints.find(h => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
  if (!factor) throw new Error("This account uses a second step this page can't handle.");
  return resolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(factor.uid, code));
}

/** Changing security settings needs the password again. */
export async function confirmPassword(auth, password, code) {
  try {
    await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, password));
  } catch (error) {
    if (error.code !== "auth/multi-factor-auth-required") throw error;
    if (!code) throw Object.assign(new Error("code-needed"), { code: "code-needed" });
    await finishWithCode(auth, error, code);
  }
}

export const authenticator = user => multiFactor(user).enrolledFactors.find(f => f.factorId === TotpMultiFactorGenerator.FACTOR_ID) || null;
export const verifyEmail = user => sendEmailVerification(user);

export async function startAuthenticator(user) {
  const secret = await TotpMultiFactorGenerator.generateSecret(await multiFactor(user).getSession());
  return { secret, key: secret.secretKey, url: secret.generateQrCodeUrl(user.email, "Hackers Cup") };
}
export const finishAuthenticator = (user, secret, code) =>
  multiFactor(user).enroll(TotpMultiFactorGenerator.assertionForEnrollment(secret, code), "Google Authenticator");
export const removeAuthenticator = user => multiFactor(user).unenroll(authenticator(user));

/** What went wrong, in words. */
export function securityError(e) {
  const code = String(e?.code || "");
  if (e?.name === "NotAllowedError" || e?.name === "AbortError") return "Cancelled.";
  if (e?.name === "InvalidStateError") return "This device already has a passkey here.";
  if (e?.passkey) return e.message === "recent-sign-in" ? "Enter your password again." : e.message;
  return {
    "auth/invalid-credential": "That password isn't right.", "auth/wrong-password": "That password isn't right.",
    "auth/invalid-verification-code": "That code isn't right. Use the newest one.", "auth/totp-challenge-timeout": "That took too long. Start again.",
    "auth/operation-not-allowed": "Authenticator codes aren't switched on in Firebase yet.", "auth/unverified-email": "Verify your email address first.",
    "auth/too-many-requests": "Too many attempts. Wait a moment.", "auth/requires-recent-login": "Enter your password again.",
    "code-needed": "Enter the code from Google Authenticator too."
  }[code] || e?.message || "That didn't work.";
}
