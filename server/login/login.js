// The Arkestra login: passkey first, password + TOTP (or a recovery code) as the fallback, and after a
// password login one offer to save a passkey on this device. The server routes live under /_arkestra/.
"use strict";
const API = "/_arkestra";
const OFFER_KEY = "arkestra.passkeyOffer";
const $ = (id) => document.getElementById(id);
const steps = { cred: $("step-cred"), code: $("step-code"), offer: $("step-offer") };
let pending = null; // { username, password, recovery } between the steps; the password stays only in memory

const MESSAGES = {
  invalid: "Hibás felhasználónév, jelszó vagy kód.",
  locked: "Túl sok sikertelen próbálkozás. Próbáld újra később.",
  busy: "Túl sok sikertelen próbálkozás. Próbáld újra később.",
  "not-configured": "A belépés még nincs beállítva a szerveren.",
  unavailable: "A belépés most nem elérhető. Próbáld újra később.",
  passkey: "Ez a passkey nem ismert ezen a szerveren.",
};
const say = (code) => MESSAGES[code] ?? "Váratlan hiba történt. Próbáld újra.";

const b64uToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const bytesToB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function api(route, body) {
  const res = await fetch(API + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}), credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "error");
  return data;
}

function show(name) {
  for (const [key, el] of Object.entries(steps)) el.hidden = key !== name;
}
const enter = () => location.replace("/");
const offerDeclined = () => { try { return localStorage.getItem(OFFER_KEY) === "no"; } catch { return false; } };

function showCred() {
  pending = null;
  show("cred");
  const noPasskey = !window.PublicKeyCredential;
  $("passkey-login").hidden = noPasskey;
  $("use-password").hidden = noPasskey;
  $("pw").hidden = !noPasskey;
  (noPasskey ? $("username") : $("passkey-login")).focus();
}

function renderCode() {
  const recovery = Boolean(pending?.recovery);
  $("code-title").textContent = recovery ? "Írd be a helyreállító kódot" : "Írd be a TOTP kódot";
  $("code-note").textContent = recovery ? "Az egyszer használható kódok egyike. Használat után törlődik." : "Az authenticator alkalmazásodban látható 6 számjegy.";
  $("code-label").textContent = recovery ? "Helyreállító kód" : "TOTP kód";
  $("code-mode").textContent = recovery ? "Van telefonom · TOTP kód" : "Nincs nálam a telefonom · helyreállító kód";
  $("code").maxLength = recovery ? 13 : 6;
  $("code").inputMode = recovery ? "text" : "numeric";
}

$("use-password").addEventListener("click", () => {
  $("pw").hidden = false;
  $("use-password").hidden = true;
  $("username").focus();
});

$("cred-form").addEventListener("submit", (e) => {
  e.preventDefault();
  $("cred-error").textContent = "";
  const username = $("username").value.trim();
  const password = $("password").value;
  if (!username || !password) {
    $("cred-error").textContent = "Add meg a felhasználónevet és a jelszót.";
    return;
  }
  // Both go to the server together with the code: a password-only request would count as a failed login.
  pending = { username, password, recovery: false };
  $("password").value = "";
  $("code").value = "";
  $("code-error").textContent = "";
  renderCode();
  show("code");
  $("code").focus();
});

$("code-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!pending) return showCred();
  $("code-error").textContent = "";
  try {
    await api("/login", { username: pending.username, password: pending.password, code: $("code").value.trim() });
    if (window.PublicKeyCredential && !offerDeclined()) {
      show("offer");
      $("offer-save").focus();
    } else {
      pending = null;
      enter();
    }
  } catch (err) {
    $("code-error").textContent = say(err.message);
  }
});

$("code-mode").addEventListener("click", () => {
  if (!pending) return;
  pending.recovery = !pending.recovery;
  $("code").value = "";
  renderCode();
  $("code").focus();
});

$("back").addEventListener("click", () => {
  const username = pending?.username ?? "";
  showCred();
  $("pw").hidden = false;
  $("use-password").hidden = true;
  $("username").value = username;
  $("password").focus();
});

$("passkey-login").addEventListener("click", async () => {
  $("cred-error").textContent = "";
  try {
    const opts = await api("/passkey/login/options");
    const cred = await navigator.credentials.get({ publicKey: { challenge: b64uToBytes(opts.challenge), rpId: opts.rpId, allowCredentials: [], userVerification: opts.userVerification, timeout: opts.timeout } });
    await api("/passkey/login/verify", {
      id: bytesToB64u(cred.rawId),
      type: cred.type,
      response: {
        clientDataJSON: bytesToB64u(cred.response.clientDataJSON),
        authenticatorData: bytesToB64u(cred.response.authenticatorData),
        signature: bytesToB64u(cred.response.signature),
      },
    });
    enter();
  } catch (err) {
    $("cred-error").textContent = err.name === "NotAllowedError" ? "A passkey-s belépés megszakadt." : say(err.message);
  }
});

$("offer-save").addEventListener("click", async () => {
  $("offer-error").textContent = "";
  try {
    const current = pending.password;
    const opts = await api("/passkey/register/options", { current });
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: b64uToBytes(opts.challenge),
        rp: opts.rp,
        user: { id: b64uToBytes(opts.user.id), name: opts.user.name, displayName: opts.user.displayName },
        pubKeyCredParams: opts.pubKeyCredParams,
        timeout: opts.timeout,
        attestation: opts.attestation,
        authenticatorSelection: opts.authenticatorSelection,
        excludeCredentials: (opts.excludeCredentials ?? []).map((c) => ({ ...c, id: b64uToBytes(c.id) })),
      },
    });
    await api("/passkey/register/verify", {
      current,
      name: navigator.userAgent.includes("iPhone") ? "iPhone" : navigator.userAgent.includes("Mac") ? "Mac" : "Passkey",
      id: bytesToB64u(cred.rawId),
      type: cred.type,
      response: {
        clientDataJSON: bytesToB64u(cred.response.clientDataJSON),
        attestationObject: bytesToB64u(cred.response.attestationObject),
        transports: cred.response.getTransports?.() ?? [],
      },
    });
    pending = null;
    enter();
  } catch (err) {
    $("offer-error").textContent = err.name === "NotAllowedError" ? "A passkey mentése megszakadt." : say(err.message);
  }
});

$("offer-skip").addEventListener("click", () => {
  try { localStorage.setItem(OFFER_KEY, "no"); } catch { /* a private window keeps nothing */ }
  pending = null;
  enter();
});

showCred();
