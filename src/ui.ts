/**
 * Every page the worker serves. One layout, one stylesheet, no script tag.
 *
 * The palette is the site palette: deep navy ground, one warm gold accent used
 * only for links and the primary button. Mobile first. Forms only, so a coach
 * on a phone in a dugout with one bar still gets a working page.
 */

const CSS = `
:root {
  --navy-900:#0a1526; --navy-850:#0d1b30; --navy-800:#112339;
  --line:#21395a; --line-soft:#1a2c46;
  --gold:#e0a530; --gold-dim:#b8842a;
  --text:#eef3fa; --text-mid:#b6c4d8; --text-dim:#8698b1;
  --radius:10px;
  --sans:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  color-scheme: dark;
}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--navy-900);color:var(--text);font-family:var(--sans);
  font-size:17px;line-height:1.6;-webkit-font-smoothing:antialiased}
a{color:var(--gold);text-decoration:none}
a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--gold);outline-offset:3px;border-radius:4px}
.wrap{width:100%;max-width:720px;margin:0 auto;padding:0 20px}
header.bar{border-bottom:1px solid var(--line-soft);background:var(--navy-850)}
header.bar .wrap{display:flex;align-items:center;gap:14px;min-height:60px;flex-wrap:wrap}
.brand{font-weight:700;letter-spacing:-0.02em;color:var(--text)}
.brand span{color:var(--gold)}
nav.crumbs{margin-left:auto;font-size:0.92rem;color:var(--text-dim)}
nav.crumbs a{margin-left:14px}
main{padding:28px 0 56px}
h1,h2,h3{line-height:1.15;letter-spacing:-0.02em;margin:0 0 0.5em;font-weight:700}
h1{font-size:clamp(1.7rem,5.4vw,2.4rem)}
h2{font-size:clamp(1.25rem,3.6vw,1.6rem);margin-top:1.4em}
h3{font-size:1.05rem}
p{margin:0 0 1em;max-width:62ch}
ul,ol{max-width:62ch;padding-left:22px}
li{margin:0 0 0.4em}
.lede{font-size:1.08rem;color:var(--text-mid)}
.note{color:var(--text-dim);font-size:0.95rem}
.card{background:var(--navy-850);border:1px solid var(--line-soft);
  border-radius:var(--radius);padding:20px;margin:0 0 20px}
label{display:block;font-weight:600;margin:16px 0 6px}
input[type=text],input[type=email],textarea,select{
  width:100%;padding:12px 13px;font:inherit;font-size:16px;color:var(--text);
  background:var(--navy-800);border:1px solid var(--line);border-radius:8px}
textarea{min-height:190px;resize:vertical;line-height:1.5}
textarea.tall{min-height:300px}
input[type=file]{width:100%;font:inherit;font-size:15px;color:var(--text-mid);
  background:var(--navy-800);border:1px solid var(--line);border-radius:8px;padding:11px}
button{font:inherit;font-weight:600;font-size:16px;padding:12px 20px;border-radius:8px;
  border:1px solid var(--gold);background:var(--gold);color:var(--navy-900);cursor:pointer;
  margin-top:18px}
button.quiet{background:transparent;color:var(--text);border-color:var(--line)}
button.danger{background:transparent;color:#f3b0a8;border-color:#7a3b34}
.msg{border-radius:8px;padding:13px 15px;margin:0 0 20px;border:1px solid}
.msg.ok{border-color:#2f6b46;background:#0e2a1c;color:#c7ecd4}
.msg.bad{border-color:#7a3b34;background:#2a120f;color:#f3ccc6}
code,pre,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
code{background:var(--navy-800);border:1px solid var(--line-soft);border-radius:5px;
  padding:2px 6px;font-size:0.92em;word-break:break-all}
pre{background:var(--navy-800);border:1px solid var(--line-soft);border-radius:8px;
  padding:14px;overflow-x:auto;font-size:0.88rem;line-height:1.5}
.codebox{background:var(--navy-800);border:1px solid var(--line);border-radius:8px;
  padding:14px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  font-size:1.05rem;letter-spacing:0.06em;word-break:break-all;color:var(--gold)}
table{width:100%;border-collapse:collapse;font-size:0.93rem;margin:0 0 16px}
th,td{text-align:left;padding:7px 9px;border-bottom:1px solid var(--line-soft);vertical-align:top}
th{color:var(--text-dim);font-weight:600;font-size:0.82rem;text-transform:uppercase;letter-spacing:0.06em}
.scroll{overflow-x:auto}
footer.foot{border-top:1px solid var(--line-soft);padding:22px 0 40px;color:var(--text-dim);
  font-size:0.9rem}
@media (min-width:700px){ body{font-size:17px} }
`;

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface PageOptions {
  title: string;
  body: string;
  crumbs?: Array<{ href: string; text: string }>;
  status?: number;
}

/** The one line at the bottom of every page. It is a promise, so it is on every page. */
export const FOOTER_LINE = "Bench Coach never sends anything.";

export function page(options: PageOptions): Response {
  const crumbs = (options.crumbs ?? [])
    .map((c) => `<a href="${escapeHtml(c.href)}">${escapeHtml(c.text)}</a>`)
    .join("");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(options.title)} | Bench Coach</title>
<style>${CSS}</style>
</head>
<body>
<header class="bar"><div class="wrap">
  <div class="brand">Bench Coach <span>by YourDataScouting</span></div>
  <nav class="crumbs">${crumbs}</nav>
</div></header>
<main><div class="wrap">
${options.body}
</div></main>
<footer class="foot"><div class="wrap">${FOOTER_LINE}</div></footer>
</body>
</html>`;
  return new Response(html, {
    status: options.status ?? 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

export function banner(kind: "ok" | "bad", text: string): string {
  return `<p class="msg ${kind}">${escapeHtml(text)}</p>`;
}

/** The nav a signed in coach sees on every setup page. */
export const SETUP_CRUMBS = [
  { href: "/setup", text: "Setup" },
  { href: "/setup/connect", text: "Connect" },
];
