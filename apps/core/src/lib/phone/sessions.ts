import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const SECURE_COOKIE = "__Host-devhub-phone";
const LAN_COOKIE = "devhub-phone";
const PAIR_TTL = 5 * 60_000;
const phoneRequests = new WeakSet<Request>();
export const isPhoneRequest = (request: Request): boolean => phoneRequests.has(request);
export type PhoneGate = (request: Request) => Promise<Request | Response>;

function matches(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}


function cookieName(origin: string): string {
  return new URL(origin).protocol === "https:" ? SECURE_COOKIE : LAN_COOKIE;
}
function sessionCookie(origin: string, key: string): string {
  const name = cookieName(origin);
  const secure = name === SECURE_COOKIE ? " Secure;" : "";
  return `${name}=${key}; Path=/;${secure} HttpOnly; SameSite=Strict; Max-Age=7776000`;
}

const pairingPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#111416"><link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials"><link rel="apple-touch-icon" href="/icon-180.png"><title>Pair DevHub</title><style>body{font:17px system-ui;background:#111416;color:#eef0f2;max-width:28rem;padding:3rem 1.5rem;margin:auto}input,button{box-sizing:border-box;font:inherit;padding:.8rem;border-radius:.5rem;width:100%;margin:.4rem 0}input{background:#20272b;color:inherit;border:1px solid #687780}button{background:#a6d1e7;color:#111416;border:0}p{line-height:1.5}#status{min-height:3rem}</style><h1>Pair this phone</h1><p>On your Mac, open Status → Phone access and create a pairing code.</p><form><label for="code">Pairing code</label><input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{8,9}" maxlength="9" required><button>Pair phone</button></form><p id="status" role="status"></p><p>To install, use your browser’s Install app or Share → Add to Home Screen. If the installed app asks to pair again, enter a fresh code here.</p><script src="/phone-pair.js"></script></html>`;
const pairingScript = `const form=document.querySelector('form'),status=document.querySelector('#status'),code=document.querySelector('#code');async function pair(token){status.textContent='Pairing…';try{const response=await fetch('/api/phone/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});const result=await response.json();if(!response.ok)throw new Error(result.error);location.replace('/');}catch(error){status.textContent=error.message;form.querySelector('button').disabled=false;}}form.addEventListener('submit',event=>{event.preventDefault();form.querySelector('button').disabled=true;pair(code.value.replace(/ /g,''));});const token=location.hash.slice(1);history.replaceState(null,'',location.pathname);if(token)pair(token);`;

/** All phone traffic passes this gate, including reads, assets and WebSocket upgrades. */
export class PhoneSessions {
  private readonly pairs = new Map<string, { code: string; expiresAt: number }>();
  private failures = 0;
  private failureWindow = 0;
  constructor(private readonly key: string, readonly origin: string, readonly requirePairing = true) {}

  createPairing() {
    const now = Date.now();
    for (const [token, pair] of this.pairs) if (pair.expiresAt <= now) this.pairs.delete(token);
    if (this.pairs.size >= 16) this.pairs.delete(this.pairs.keys().next().value!);
    const token = randomBytes(32).toString("base64url");
    let code: string;
    do { code = String(randomInt(100_000_000)).padStart(8, "0"); } while ([...this.pairs.values()].some(pair => pair.code === code));
    const expiresAt = now + PAIR_TTL;
    this.pairs.set(token, { code, expiresAt });
    return { url: `${this.origin}/pair#${token}`, code, expiresAt };
  }

  authenticated(request: Request): boolean {
    const name = cookieName(this.origin);
    const cookie = request.headers.get("cookie")?.split(";").map(value => value.trim()).find(value => value.startsWith(`${name}=`));
    return Boolean(cookie && matches(cookie.slice(name.length + 1), this.key));
  }

  gate: PhoneGate = async request => {
    const pathname = new URL(request.url).pathname;
    const safe = request.method === "GET" || request.method === "HEAD";
    const origin = request.headers.get("origin");
    if ((!safe || origin) && origin !== new URL(request.url).origin) return Response.json({ error: "Open the paired DevHub address to continue." }, { status: 403 });
    const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
    if (pathname === "/phone-pair.js" && safe) return new Response(pairingScript, { headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" } });
    if (pathname === "/pair" && safe) return new Response(pairingPage, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; manifest-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" } });
    if (pathname === "/api/phone/pair" && request.method === "POST") {
      if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415 });
      const now = Date.now();
      if (now - this.failureWindow > 60_000) { this.failures = 0; this.failureWindow = now; }
      if (this.failures >= 10) return Response.json({ error: "Too many attempts. Try again in a minute." }, { status: 429, headers: { ...headers, "Retry-After": "60" } });
      const reader = request.body?.getReader();
      let raw = "";
      if (reader) {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            raw += new TextDecoder().decode(value);
            if (raw.length > 256) { await reader.cancel(); return new Response(null, { status: 413 }); }
          }
        } finally { reader.releaseLock(); }
      }
      let token: unknown;
      try { token = (JSON.parse(raw) as { token?: unknown }).token; } catch { return new Response(null, { status: 400 }); }
      const pair = typeof token === "string" && /^[a-zA-Z0-9_-]{8,64}$/.test(token)
        ? [...this.pairs].find(([key, entry]) => matches(token, key) || matches(token, entry.code)) : undefined;
      if (!pair || pair[1].expiresAt <= now) {
        this.failures++;
        return Response.json({ error: "This code has expired or was already used. Create another on your Mac." }, { status: 401, headers });
      }
      this.pairs.delete(pair[0]);
      return Response.json({ paired: true }, { headers: { ...headers, "Set-Cookie": sessionCookie(this.origin, this.key) } });
    }
    // Brand assets and the install manifest contain no workspace data.
    if (safe && ["/manifest.webmanifest", "/icon-180.png", "/icon-192.png", "/icon-512.png", "/favicon.svg"].includes(pathname)) return request;
    if (this.requirePairing && !this.authenticated(request)) return safe && request.headers.get("accept")?.includes("text/html")
      ? new Response(pairingPage, { status: 401, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } })
      : Response.json({ error: "Pair this phone from Status → Phone access on your Mac." }, { status: 401, headers });
    // Every app origin needs the read-only bootstrap; its route returns only phone-safe fields.
    const bootstrap = safe && pathname === "/api/desktop/first-run";
    if (!bootstrap && /^\/api\/(?:desktop|terminal|editor)(?:\/|$)/.test(pathname)) return Response.json({ error: "This action is available on your computer." }, { status: 403, headers });
    // A paired phone is a dashboard session, never a desktop/plugin-management credential.
    const clean = new Headers(request.headers);
    for (const name of ["cookie", "x-devhub-secret", "x-devhub-plugin-token"]) clean.delete(name);
    const paired = new Request(request, { headers: clean });
    phoneRequests.add(paired);
    return paired;
  };
}
