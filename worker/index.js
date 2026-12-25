// Larder "Cook on HomeView" short links for robertchilds.dev.
//
// POST /larder/cook/api/share   JSON recipe in, {"url": "...", "expiresAt": "..."} out.
// GET  /larder/cook/<id>        recipe page with schema.org Recipe data for HomeView's Start Cooking.
// Anything else falls through to the static site.
//
// Privacy: recipes are stored in Workers KV for 24 hours, then deleted automatically.
// Nothing about the person is stored, and recipe text is never logged.

const TTL_SECONDS = 24 * 60 * 60;
const MAX_BODY = 32 * 1024;
const MAX_ITEMS = 200;
const MAX_TEXT = 2000;
const ID_RE = /^[A-Za-z0-9]{10}$/;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");

    if (path === "/larder/cook/api/share") {
      if (request.method !== "POST") return json({ error: "Use POST." }, 405, { Allow: "POST" });
      return share(request, env, url);
    }

    const m = path.match(/^\/larder\/cook\/([A-Za-z0-9]+)$/);
    if (m && ID_RE.test(m[1]) && (request.method === "GET" || request.method === "HEAD")) {
      return show(m[1], env);
    }

    return env.ASSETS.fetch(request);
  },
};

async function share(request, env, url) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const { success } = await env.SHARE_LIMIT.limit({ key: "share:" + ip });
  if (!success) return json({ error: "Too many shares. Try again in a minute." }, 429, { "Retry-After": "60" });

  if (!(request.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json")) {
    return json({ error: "Send JSON." }, 415);
  }
  const len = Number(request.headers.get("Content-Length") || "0");
  if (len > MAX_BODY) return json({ error: "Recipe is too large." }, 413);

  let text;
  try { text = await request.text(); } catch { return json({ error: "Could not read the recipe." }, 400); }
  if (text.length > MAX_BODY) return json({ error: "Recipe is too large." }, 413);

  let raw;
  try { raw = JSON.parse(text); } catch { return json({ error: "Not valid JSON." }, 400); }
  const recipe = clean(raw);
  if (!recipe) return json({ error: "A recipe needs a title and ingredients or steps." }, 422);

  let id = null;
  for (let i = 0; i < 3 && !id; i++) {
    const candidate = newId();
    if ((await env.LARDER_RECIPES.get("r:" + candidate)) === null) id = candidate;
  }
  if (!id) return json({ error: "Please try again." }, 503);

  const expiresAt = new Date(Date.now() + TTL_SECONDS * 1000).toISOString();
  await env.LARDER_RECIPES.put("r:" + id, JSON.stringify(recipe), { expirationTtl: TTL_SECONDS });
  return json({ url: `${url.origin}/larder/cook/${id}`, expiresAt }, 201);
}

async function show(id, env) {
  const stored = await env.LARDER_RECIPES.get("r:" + id);
  let recipe = null;
  if (stored) { try { recipe = clean(JSON.parse(stored)); } catch { recipe = null; } }
  if (!recipe) return html(expiredPage(), 404);
  return html(recipePage(recipe), 200);
}

// ---------- validation ----------

function str(v) { return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_TEXT) : ""; }
function mins(v) { return (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 100000) ? Math.round(v) : 0; }
function lines(v) { return Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, MAX_ITEMS) : []; }
function httpsURL(v) {
  const s = str(v);
  if (!s) return "";
  try { const u = new URL(s); return u.protocol === "https:" ? u.href : ""; } catch { return ""; }
}

// Accepts the short keys Larder sends: v, n, y, p, c, t, i, s, m, u, a.
function clean(raw) {
  if (!raw || typeof raw !== "object" || raw.v !== 1) return null;
  const r = {
    v: 1,
    n: str(raw.n).slice(0, 200), y: str(raw.y).slice(0, 100),
    p: mins(raw.p), c: mins(raw.c), t: mins(raw.t),
    i: lines(raw.i), s: lines(raw.s),
    m: httpsURL(raw.m), u: httpsURL(raw.u), a: str(raw.a).slice(0, 100),
  };
  if (!r.n || (!r.i.length && !r.s.length)) return null;
  if (!r.t && (r.p || r.c)) r.t = r.p + r.c;
  return r;
}

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let s = "";
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return s;
}

// ---------- rendering ----------

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function iso(m) { return "PT" + (m >= 60 ? Math.floor(m / 60) + "H" : "") + (m % 60 ? (m % 60) + "M" : ""); }
function human(m) { const h = Math.floor(m / 60), r = m % 60; return (h ? h + " hr" : "") + (h && r ? " " : "") + (r ? r + " min" : ""); }

function jsonLD(r) {
  const o = {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: r.n,
    recipeIngredient: r.i,
    recipeInstructions: r.s.map((text, i) => ({ "@type": "HowToStep", position: i + 1, text })),
  };
  if (r.y) o.recipeYield = r.y;
  if (r.p) o.prepTime = iso(r.p);
  if (r.c) o.cookTime = iso(r.c);
  if (r.t) o.totalTime = iso(r.t);
  if (r.m) o.image = [r.m];
  if (r.a) o.author = { "@type": "Organization", name: r.a };
  if (r.u) o.isBasedOn = r.u;
  return JSON.stringify(o).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

const STYLE = `
:root{--bg:#FBF8F2;--card:#FFFFFF;--text:#161513;--muted:#5C574E;--head:#161513;--accent:#B8301B;--accent-soft:#FBE3DC;--border:#E7E1D6;
--serif:ui-serif,"New York","Iowan Old Style",Georgia,serif;--sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif}
@media (prefers-color-scheme:dark){:root{--bg:#121110;--card:#1F1D1A;--text:#FBF8F2;--muted:#C9C2B6;--head:#FBF8F2;--accent:#F2B01E;--accent-soft:#2E2924;--border:#3A352E}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:18px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
.wrap{max-width:760px;margin:0 auto;padding:40px 22px 64px}
.brand{display:flex;align-items:center;gap:12px;margin-bottom:28px;color:var(--muted);font:500 13px/1.3 var(--sans);letter-spacing:.12em;text-transform:uppercase}
.brand img{width:36px;height:36px;border-radius:9px;box-shadow:0 1px 2px rgba(0,0,0,.2),0 4px 12px rgba(22,21,19,.18)}
h1{font:600 clamp(32px,6vw,44px)/1.12 var(--serif);color:var(--head);margin:0 0 12px;letter-spacing:-.015em}
h2{font:600 24px/1.25 var(--serif);color:var(--head);margin:0 0 12px}
.photo{width:100%;max-height:420px;object-fit:cover;border-radius:16px;margin:0 0 20px;display:block;background:var(--accent-soft)}
.meta{display:flex;flex-wrap:wrap;gap:6px 22px;color:var(--muted);font-size:16px;padding:12px 0;border-top:1px solid var(--border);border-bottom:1px solid var(--border);margin:0 0 24px}
.meta strong{color:var(--text);font-weight:600}
section{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:22px 24px;margin-top:16px}
ul.ing{margin:0;padding-left:22px}ul.ing li{margin-bottom:6px}
ol.steps{margin:0;padding:0;list-style:none;counter-reset:step}
ol.steps li{counter-increment:step;position:relative;padding-left:44px;margin-bottom:16px}ol.steps li:last-child{margin-bottom:0}
ol.steps li::before{content:counter(step);position:absolute;left:0;top:0;width:30px;height:30px;border-radius:50%;background:var(--accent-soft);color:var(--accent);font:600 15px/30px var(--sans);text-align:center;font-variant-numeric:tabular-nums}
.source,.note{margin-top:20px;color:var(--muted);font-size:15px}
a{color:var(--accent);text-underline-offset:2px}a:focus-visible{outline:3px solid var(--accent);outline-offset:3px;border-radius:6px}
footer{color:var(--muted);font-size:14px;text-align:center;margin-top:40px}footer a{color:var(--muted)}`;

function shell(title, head, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#161513">
<link rel="icon" type="image/png" href="/apps/icons/larder.png">
<link rel="apple-touch-icon" href="/apps/icons/larder.png">
${head}
<style>${STYLE}</style>
</head>
<body>
<div class="wrap">
<header class="brand"><img src="/apps/icons/larder.png" alt="" width="36" height="36"><span>Shared from Larder</span></header>
${body}
<footer><p><a href="/larder/">Larder: Pantry &amp; Recipes</a> &middot; <a href="/larder/privacy/">Privacy</a></p></footer>
</div>
</body>
</html>`;
}

function recipePage(r) {
  const meta = [["Makes", r.y], ["Prep", r.p && human(r.p)], ["Cook", r.c && human(r.c)], ["Total", r.t && human(r.t)]]
    .filter((p) => p[1]).map((p) => `<span><strong>${p[0]}: </strong>${esc(p[1])}</span>`).join("");
  let body = `<main>\n<h1>${esc(r.n)}</h1>\n`;
  if (r.m) body += `<img class="photo" src="${esc(r.m)}" alt="${esc(r.n)}" referrerpolicy="no-referrer">\n`;
  if (meta) body += `<p class="meta">${meta}</p>\n`;
  if (r.i.length) body += `<section><h2>Ingredients</h2><ul class="ing">${r.i.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></section>\n`;
  if (r.s.length) body += `<section><h2>Steps</h2><ol class="steps">${r.s.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></section>\n`;
  if (r.u) {
    let label = r.a;
    if (!label) { try { label = new URL(r.u).hostname.replace(/^www\./, ""); } catch { label = "source"; } }
    body += `<p class="source">Original recipe: <a href="${esc(r.u)}" rel="noopener noreferrer nofollow">${esc(label)}</a></p>\n`;
  }
  body += `<p class="note">This link stops working 24 hours after it was shared.</p>\n</main>`;
  return shell(`${r.n} — Larder`, `<script type="application/ld+json">${jsonLD(r)}</script>`, body);
}

function expiredPage() {
  return shell("Recipe link expired — Larder", "", `<main>
<h1>This recipe link has expired</h1>
<p>Recipes sent from Larder are kept for 24 hours, then deleted. To cook it again, open the recipe in Larder, tap the share button and choose <b>Cook on HomeView</b>.</p>
</main>`);
}

// ---------- responses ----------

const SECURITY = {
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

function html(body, status) {
  return new Response(body, {
    status,
    headers: {
      ...SECURITY,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; img-src 'self' https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

function json(obj, status, extra = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { ...SECURITY, "Content-Type": "application/json", ...extra } });
}
