/**
 * The pages a coach uses to get set up. Forms only, no script tag anywhere.
 *
 * Uploading is two steps everywhere it matters: the server reads the file,
 * shows the coach exactly what it understood, and waits. Nothing is written
 * until he looks at the preview and presses the button. A coach whose export
 * has a column called "Player Name" instead of "player" finds that out on a
 * page, in a sentence, rather than by wondering later why the roster is empty.
 */

import {
  chartedOpponents,
  coachesOnProgram,
  deleteCoachData,
  getPhilosophy,
  getRoster,
  getSchedule,
  recentDrafts,
  replaceChartedFacts,
  replaceRoster,
  replaceSchedule,
  setPhilosophy,
} from "./db";
import { MAX_FACT_ROWS, MAX_PROGRAM_FACTS, parseFacts, parseRoster, parseSchedule } from "./parse";
import { banner, escapeHtml, page, SETUP_CRUMBS } from "./ui";
import type { CoachFactRow, CoachRow, Env, RosterRow, ScheduleRow } from "./types";

const CRUMBS = [...SETUP_CRUMBS, { href: "/setup/signout", text: "Sign out" }];

function redirect(to: string): Response {
  return new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store" } });
}

/** A file input or a textarea, whichever the coach filled in. */
async function uploadedText(form: FormData): Promise<string> {
  const file = form.get("file");
  if (file && typeof file !== "string" && file.size > 0) return file.text();
  return String(form.get("pasted") ?? "");
}

/* ------------------------------------------------------------------ *
 * The dashboard
 * ------------------------------------------------------------------ */

export async function setupHome(env: Env, coach: CoachRow, flash?: string): Promise<Response> {
  const [roster, schedule, philosophy, drafts, staff, charted] = await Promise.all([
    getRoster(env, coach.program_id),
    getSchedule(env, coach.program_id),
    getPhilosophy(env, coach.program_id),
    recentDrafts(env, coach.program_id, 5),
    coachesOnProgram(env, coach.program_id),
    chartedOpponents(env, coach.program_id),
  ]);
  const chartedFacts = charted.reduce((sum, o) => sum + o.facts, 0);

  const draftList = drafts.length
    ? drafts
        .map(
          (d) =>
            `<details><summary>${escapeHtml(d.created_at.slice(0, 16).replace("T", " "))} to ${escapeHtml(d.kind)}, asked for by ${escapeHtml(d.coach_email ?? "a coach who has since left")}</summary><pre>${escapeHtml(d.draft)}</pre></details>`,
        )
        .join("")
    : '<p class="note">No drafts yet. When anybody on this staff asks Bench Coach for a message, the draft lands here as well as in the chat.</p>';

  /*
   * Who else is on this program, said plainly on the page a coach lands on.
   * These are shared files now, and a coach has to be able to see that at a
   * glance rather than find it out the morning his roster has changed.
   */
  const others = staff.filter((c) => c.id !== coach.id);
  const staffCard = `
<div class="card">
  <h2 style="margin-top:0">Who is on this program</h2>
  ${
    others.length
      ? `<p>You and ${others.length === 1 ? "one other coach" : `${others.length} other coaches`}. Everybody here reads and changes the same roster, schedule, philosophy and drafts.</p>
  <ul>${[coach.email, ...others.map((c) => c.email)]
    .map((e) => `<li>${escapeHtml(e)}${e === coach.email ? " (you)" : ""}</li>`)
    .join("")}</ul>
  <p class="note">An upload replaces what is on file for all of you. The record of which tools ran still says
  which address ran them, so nothing here is anonymous.</p>`
      : `<p>Just you, ${escapeHtml(coach.email)}. Nobody else can read or change these files.</p>
  <p class="note">If another coach on your staff should work from these same files, ask for a code for him and
  say it is for this program. He signs in with his own address and lands on your roster and your schedule.</p>`
  }
</div>`;

  return page({
    title: "Setup",
    crumbs: CRUMBS,
    body: `
${flash ? banner("ok", flash) : ""}
<h1>Your Bench Coach</h1>
<p class="lede">Signed in as ${escapeHtml(coach.email)}${coach.program_label ? `, ${escapeHtml(coach.program_label)}` : ""}.</p>

<div class="card">
  <h2 style="margin-top:0">What is on file</h2>
  <table>
    <tr><th>Roster</th><td>${roster.length} players${roster.length ? "" : ", nothing uploaded yet"} <a href="/setup/roster">upload</a></td></tr>
    <tr><th>Schedule</th><td>${schedule.length} games${schedule.length ? "" : ", nothing uploaded yet"} <a href="/setup/schedule">upload</a></td></tr>
    <tr><th>Philosophy</th><td>${philosophy ? "on file" : "not written yet"} <a href="/setup/philosophy">edit</a></td></tr>
    <tr><th>Your charting</th><td>${
      chartedFacts
        ? `${chartedFacts} facts on ${charted.length === 1 ? "one opponent" : `${charted.length} opponents`}: ${escapeHtml(charted.map((o) => o.opponent).join(", "))}`
        : "nothing charted yet"
    } <a href="/setup/facts">upload</a></td></tr>
  </table>
  <p class="note">Charting is what your staff wrote down about another team. It is kept apart from the
  scouting built from public data, and every answer says which of the two a number came from.</p>
</div>

${staffCard}

<div class="card">
  <h2 style="margin-top:0">Connect it</h2>
  <p>Paste one address into the app you already use and Bench Coach shows up there.</p>
  <p><a href="/setup/connect">How to connect Claude or ChatGPT</a></p>
</div>

<div class="card">
  <h2 style="margin-top:0">Drafts waiting for you</h2>
  ${draftList}
</div>

<div class="card">
  <h2 style="margin-top:0">Delete everything</h2>
  <p class="note">Your roster, your schedule, your philosophy, your drafts, and the account. It cannot be undone.</p>
  <p><a href="/setup/delete">Delete my data</a></p>
</div>
`,
  });
}

/* ------------------------------------------------------------------ *
 * Roster
 * ------------------------------------------------------------------ */

export async function rosterPage(env: Env, coach: CoachRow, error?: string): Promise<Response> {
  const rows = await getRoster(env, coach.program_id);
  return page({
    title: "Roster",
    crumbs: CRUMBS,
    body: `
<h1>Roster</h1>
${error ? banner("bad", error) : ""}
<p class="lede">A CSV with one row per player. Upload the file or paste it in. Uploading replaces whatever
is on file now.</p>
<div class="card">
  <p><strong>Columns.</strong> Only two matter: a player column and a positions column. The header can say
  player, name or athlete, and positions, position or pos, in any capitalization. A separate first name and
  last name column works too and gets joined. Bats, throws and notes are read if they are there and skipped
  if they are not, and a single <code>B/T</code> column holding <code>S/L</code> is split for you. Extra
  columns are ignored.</p>
  <p class="note">This takes a roster and nothing else. A pitch tracking export is refused before a single
  row of it is read.</p>
  <p><strong>Positions</strong> are every spot that player has taken reps at, separated however you like:
  <code>SS/2B/3B</code>, <code>SS, 2B</code> and <code>ss 2b</code> all read the same.</p>
  <p class="note">Positions are a record of reps, not a depth chart. Bench Coach will say so every time it
  is asked.</p>
</div>
<div class="card">
<form method="post" action="/setup/roster" enctype="multipart/form-data">
  <label for="file">Upload a CSV</label>
  <input type="file" id="file" name="file" accept=".csv,text/csv,text/plain">
  <label for="pasted">Or paste it here</label>
  <textarea id="pasted" name="pasted" placeholder="player,positions,bats,throws,notes"></textarea>
  <button type="submit">Read it and show me</button>
</form>
</div>
${rows.length ? `<h2>On file now: ${rows.length} players</h2>${rosterTableHtml(rows)}` : ""}
`,
  });
}

function rosterTableHtml(rows: RosterRow[]): string {
  const body = rows
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.player)}</td><td>${escapeHtml(r.positions ?? "")}</td>` +
        `<td>${escapeHtml(r.bats ?? "")}</td><td>${escapeHtml(r.throws ?? "")}</td>` +
        `<td>${escapeHtml(r.notes ?? "")}</td></tr>`,
    )
    .join("");
  return `<div class="scroll"><table>
<tr><th>Player</th><th>Positions</th><th>Bats</th><th>Throws</th><th>Notes</th></tr>
${body}</table></div>`;
}

export async function rosterPreview(env: Env, coach: CoachRow, form: FormData): Promise<Response> {
  const text = await uploadedText(form);
  if (!text.trim()) {
    return rosterPage(env, coach, "Nothing came through. Choose a file or paste the rows in.");
  }
  const parsed = parseRoster(text);
  if (parsed.problem) return rosterPage(env, coach, parsed.problem);
  if (parsed.rows.length === 0) {
    return rosterPage(env, coach, "That file had a header but no player rows the server could read.");
  }
  return page({
    title: "Check the roster",
    crumbs: CRUMBS,
    body: `
<h1>This is what came through</h1>
<p class="lede">${parsed.rows.length} players. Nothing has been saved yet.</p>
${parsed.skipped ? banner("bad", `${parsed.skipped} row(s) were skipped: no player name, or the same player twice.`) : ""}
${rosterTableHtml(parsed.rows)}
<form method="post" action="/setup/roster/confirm">
  <input type="hidden" name="payload" value="${escapeHtml(JSON.stringify(parsed.rows))}">
  <button type="submit">Save this roster</button>
</form>
<p class="note"><a href="/setup/roster">No, let me fix the file</a></p>
`,
  });
}

export async function rosterConfirm(env: Env, coach: CoachRow, form: FormData): Promise<Response> {
  let rows: RosterRow[] = [];
  try {
    rows = JSON.parse(String(form.get("payload") ?? "[]"));
  } catch {
    return rosterPage(env, coach, "Something went wrong reading that back. Upload the file again.");
  }
  const count = await replaceRoster(env, coach.program_id, rows);
  return setupHome(env, coach, `Roster saved. ${count} players on file.`);
}

/* ------------------------------------------------------------------ *
 * Schedule
 * ------------------------------------------------------------------ */

export async function schedulePage(env: Env, coach: CoachRow, error?: string): Promise<Response> {
  const rows = await getSchedule(env, coach.program_id);
  return page({
    title: "Schedule",
    crumbs: CRUMBS,
    body: `
<h1>Schedule</h1>
${error ? banner("bad", error) : ""}
<p class="lede">A CSV with one row per game. Upload the file or paste it in. Uploading replaces whatever is
on file now.</p>
<div class="card">
  <p><strong>Columns.</strong> A date column and an opponent column. The header can say date or game date,
  and opponent, opp or vs. Site, travel and notes are read if they are there.</p>
  <p><strong>Dates</strong> can be written any of the ways a spreadsheet writes them: <code>2027-03-14</code>,
  <code>3/14/27</code>, <code>3/14</code>, <code>Mar 14</code>, <code>14 March 2027</code>. They are stored
  the same way underneath, so the schedule sorts correctly no matter how you typed it. A date with no year
  gets this year. Two digit day and month are read American style, month first.</p>
  <p><strong>Site</strong> reads H, A and N, or the whole word.</p>
  <p><strong>Two games on one day</strong> against the same opponent is a doubleheader and both rows are
  kept. A row that is identical to another one in every column is a duplicate and only one of them is.</p>
  <p class="note">There is no time zone here. A game is a date, because that is how a schedule is handed out.</p>
</div>
<div class="card">
<form method="post" action="/setup/schedule" enctype="multipart/form-data">
  <label for="file">Upload a CSV</label>
  <input type="file" id="file" name="file" accept=".csv,text/csv,text/plain">
  <label for="pasted">Or paste it here</label>
  <textarea id="pasted" name="pasted" placeholder="date,opponent,site,travel"></textarea>
  <label for="year">Year to use for dates that do not carry one</label>
  <input type="text" id="year" name="year" inputmode="numeric" value="${new Date().getUTCFullYear()}">
  <button type="submit">Read it and show me</button>
</form>
</div>
${rows.length ? `<h2>On file now: ${rows.length} games</h2>${scheduleTableHtml(rows)}` : ""}
`,
  });
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The weekday, read off the three numbers and never off a timestamp. E5. */
function weekdayOf(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return "";
  return WEEKDAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()];
}

function scheduleTableHtml(rows: ScheduleRow[]): string {
  const doubleheaders = rows.some((r) => (r.game_no ?? 1) > 1);
  const body = rows
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.date)}</td><td>${escapeHtml(weekdayOf(r.date))}</td>` +
        `<td>${escapeHtml(r.opponent)}</td>` +
        (doubleheaders ? `<td>${escapeHtml(String(r.game_no ?? 1))}</td>` : "") +
        `<td>${escapeHtml(r.site ?? "")}</td><td>${escapeHtml(r.travel ?? "")}</td>` +
        `<td>${escapeHtml(r.notes ?? "")}</td></tr>`,
    )
    .join("");
  return `<div class="scroll"><table>
<tr><th>Date</th><th>Day</th><th>Opponent</th>${doubleheaders ? "<th>Game</th>" : ""}<th>Site</th><th>Travel</th><th>Notes</th></tr>
${body}</table></div>`;
}

export async function schedulePreview(env: Env, coach: CoachRow, form: FormData): Promise<Response> {
  const text = await uploadedText(form);
  if (!text.trim()) {
    return schedulePage(env, coach, "Nothing came through. Choose a file or paste the rows in.");
  }
  const year = Number(String(form.get("year") ?? "")) || undefined;
  const parsed = parseSchedule(text, year);
  if (parsed.problem) return schedulePage(env, coach, parsed.problem);
  if (parsed.rows.length === 0) {
    return schedulePage(
      env,
      coach,
      "No game rows could be read out of that. Every row needs a date the server can understand and an opponent.",
    );
  }
  return page({
    title: "Check the schedule",
    crumbs: CRUMBS,
    body: `
<h1>This is what came through</h1>
<p class="lede">${parsed.rows.length} games, in date order. Nothing has been saved yet.</p>
<p class="note">Read the dates. If a date came out wrong, the year box or the way the date was written is why.</p>
${parsed.skipped ? banner("bad", `${parsed.skipped} row(s) were skipped: no readable date, no opponent, or the same game twice.`) : ""}
${scheduleTableHtml(parsed.rows)}
<form method="post" action="/setup/schedule/confirm">
  <input type="hidden" name="payload" value="${escapeHtml(JSON.stringify(parsed.rows))}">
  <button type="submit">Save this schedule</button>
</form>
<p class="note"><a href="/setup/schedule">No, let me fix the file</a></p>
`,
  });
}

export async function scheduleConfirm(env: Env, coach: CoachRow, form: FormData): Promise<Response> {
  let rows: ScheduleRow[] = [];
  try {
    rows = JSON.parse(String(form.get("payload") ?? "[]"));
  } catch {
    return schedulePage(env, coach, "Something went wrong reading that back. Upload the file again.");
  }
  const count = await replaceSchedule(env, coach.program_id, rows);
  return setupHome(env, coach, `Schedule saved. ${count} games on file.`);
}

/* ------------------------------------------------------------------ *
 * Philosophy
 * ------------------------------------------------------------------ */

export async function philosophyPage(
  env: Env,
  coach: CoachRow,
  saved = false,
  error?: string,
  /** What the coach just typed, when it was refused. He does not lose it. */
  draft?: string,
): Promise<Response> {
  const text = draft ?? (await getPhilosophy(env, coach.program_id)) ?? "";
  return page({
    title: "Philosophy",
    crumbs: CRUMBS,
    status: error ? 400 : 200,
    body: `
<h1>How your staff communicates</h1>
${error ? banner("bad", error) : ""}
${saved ? banner("ok", "Saved.") : ""}
<p class="lede">Write the rules you already follow. Every draft Bench Coach writes is written against this,
and you can read it back any time.</p>
<div class="card">
  <p>Things worth putting in it: how you talk to players, how you talk to parents, how you talk to your own
  staff, and the lines you do not cross. Plain sentences. It is not a form.</p>
  <p class="note">Do not put a player's health or eligibility in here. Bench Coach will not store that
  anywhere, and this box is storage.</p>
</div>
<div class="card">
<form method="post" action="/setup/philosophy">
  <label for="text">Your rules</label>
  <textarea id="text" name="text" class="tall" placeholder="To players: short. One thing to work on, not five.">${escapeHtml(text)}</textarea>
  <button type="submit">Save</button>
</form>
</div>
`,
  });
}

/**
 * Long enough for anybody's actual rules, short enough that it cannot become a
 * handbook. This text rides along on every draft_message result and every read
 * of the philosophy resource, so a coach who pastes a fifty page staff manual
 * in here would push his own roster out of the model's context and never know
 * why the answers got worse.
 */
export const MAX_PHILOSOPHY_CHARS = 8000;

export async function philosophySave(env: Env, coach: CoachRow, form: FormData): Promise<Response> {
  const text = String(form.get("text") ?? "").trim();
  if (text.length > MAX_PHILOSOPHY_CHARS) {
    return philosophyPage(
      env,
      coach,
      false,
      `That is ${text.length.toLocaleString("en-US")} characters and the box holds ${MAX_PHILOSOPHY_CHARS.toLocaleString("en-US")}. ` +
        "Nothing was saved. This is meant to be the handful of rules you already follow, not a handbook. " +
        "Five or six sentences about how you talk to players, to parents and to your staff, and the lines you do not cross, is the whole job.",
      text,
    );
  }
  await setPhilosophy(env, coach.program_id, text);
  return philosophyPage(env, coach, true);
}

/* ------------------------------------------------------------------ *
 * Opponent facts the staff charted itself
 *
 * A high school staff charts an opponent from behind the backstop and has
 * numbers nobody else has. Until this page the only way a number reached the
 * server was a push run by hand, which is fine for one program and no use to a
 * pilot.
 *
 * It is a page and not a tool, and that is the important sentence. If the
 * assistant could write a fact, it could write a fact and then quote it back as
 * though somebody had charted it, and every number in this server would be
 * worth what a guess is worth. A coach uploads a file, reads what the server
 * understood, and presses a button. The model is nowhere near the write.
 * ------------------------------------------------------------------ */

function factsTableHtml(rows: CoachFactRow[]): string {
  const body = rows
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.opponent)}</td><td>${escapeHtml(r.pitcher)}</td>` +
        `<td>${escapeHtml(r.label)}</td><td>${escapeHtml(String(r.value))}</td>` +
        `<td>${escapeHtml(String(r.n))}</td><td>${escapeHtml(r.as_of ?? "")}</td></tr>`,
    )
    .join("");
  return `<div class="scroll"><table>
<tr><th>Opponent</th><th>Pitcher</th><th>Label</th><th>Value</th><th>n</th><th>As of</th></tr>
${body}</table></div>`;
}

export async function factsPage(env: Env, coach: CoachRow, error?: string): Promise<Response> {
  const charted = await chartedOpponents(env, coach.program_id);
  const total = charted.reduce((sum, o) => sum + o.facts, 0);
  const onFile = charted.length
    ? `<h2>On file now: ${total} charted facts</h2><div class="scroll"><table>
<tr><th>Opponent</th><th>Facts</th><th>Source written on them</th></tr>
${charted
  .map(
    (o) =>
      `<tr><td>${escapeHtml(o.opponent)}</td><td>${o.facts}</td><td>${escapeHtml(o.source ?? "")}</td></tr>`,
  )
  .join("")}</table></div>`
    : "";

  return page({
    title: "Your charting",
    crumbs: CRUMBS,
    body: `
<h1>Opponent facts your staff charted</h1>
${error ? banner("bad", error) : ""}
<p class="lede">A CSV with one row per number. Upload the file or paste it in. Uploading replaces what is on
file for the opponents named in the file, and leaves every other opponent alone.</p>
<div class="card">
  <p><strong>Columns.</strong> Five, and all five are required: <code>opponent</code>, <code>pitcher</code>,
  <code>label</code>, <code>value</code>, <code>n</code>. A sixth, <code>as_of</code>, is optional and is the
  date you charted it.</p>
  <ul>
    <li><strong>opponent</strong>: spelled the way it is spelled in your schedule file, because that is how
    you will ask about them.</li>
    <li><strong>pitcher</strong>: the arm, however you refer to him. For something about the whole team
    rather than one arm, put <code>Team</code> in this column.</li>
    <li><strong>label</strong>: what the number is, in your words, with the unit in it. Fastball usage
    percent, first pitch strikes percent, pickoff attempts per baserunner.</li>
    <li><strong>value</strong>: the number on its own. 61, not 61%. The percent sign goes in the label,
    because the label is what gets read out with the number.</li>
    <li><strong>n</strong>: how many you saw it on. A whole count: 42 pitches, 18 plate appearances.</li>
  </ul>
  <p><strong>The n is required, and it is required on purpose.</strong> Every number this server gives a
  coach carries the sample it rests on, and a number your staff charted is not exempt from that. A row
  without an n is refused rather than stored with a blank.</p>
  <p class="note">There is no fact_id column and no source column, and if your file has them they are
  ignored. The server numbers your facts itself, c1, c2 and so on, so you can tell your own charting from
  the scouting built out of public data at a glance, and the server writes the source, which says the
  numbers are your staff's own charting and carries the day you uploaded them. That is a promise this
  server makes to you and it is not something a file can change.</p>
  <p class="note">One file holds up to ${MAX_FACT_ROWS} rows, and a program holds
  ${MAX_PROGRAM_FACTS.toLocaleString("en-US")} charted facts in total. A pitch tracking export is refused
  before a single row of it is read, the same as in the other two boxes.</p>
</div>
<div class="card">
<form method="post" action="/setup/facts" enctype="multipart/form-data">
  <label for="file">Upload a CSV</label>
  <input type="file" id="file" name="file" accept=".csv,text/csv,text/plain">
  <label for="pasted">Or paste it here</label>
  <textarea id="pasted" name="pasted" placeholder="opponent,pitcher,label,value,n,as_of"></textarea>
  <label for="year">Year to use for as_of dates that do not carry one</label>
  <input type="text" id="year" name="year" inputmode="numeric" value="${new Date().getUTCFullYear()}">
  <button type="submit">Read it and show me</button>
</form>
</div>
${onFile}
`,
  });
}

export async function factsPreview(env: Env, coach: CoachRow, form: FormData): Promise<Response> {
  const text = await uploadedText(form);
  if (!text.trim()) {
    return factsPage(env, coach, "Nothing came through. Choose a file or paste the rows in.");
  }
  const year = Number(String(form.get("year") ?? "")) || undefined;
  const parsed = parseFacts(text, year);
  if (parsed.problem) return factsPage(env, coach, parsed.problem);
  if (parsed.rows.length === 0) {
    return factsPage(env, coach, "No rows the server could read came out of that file.");
  }

  const over = await wouldExceedCeiling(env, coach, parsed.rows);
  if (over) return factsPage(env, coach, over);

  const opponents = [
    ...new Map(parsed.rows.map((r) => [r.opponent.toLowerCase(), r.opponent])).values(),
  ];
  return page({
    title: "Check your charting",
    crumbs: CRUMBS,
    body: `
<h1>This is what came through</h1>
<p class="lede">${parsed.rows.length} facts on ${opponents.length === 1 ? "one opponent" : `${opponents.length} opponents`}:
${escapeHtml(opponents.join(", "))}. Nothing has been saved yet.</p>
<p class="note">Saving replaces your staff's charting for
${opponents.length === 1 ? "that opponent" : "those opponents"} and leaves everything else exactly as it is.
The scouting built from public data is not touched by this at all, and neither is any other opponent.</p>
${factsTableHtml(parsed.rows)}
<form method="post" action="/setup/facts/confirm">
  <input type="hidden" name="payload" value="${escapeHtml(JSON.stringify(parsed.rows))}">
  <button type="submit">Save this charting</button>
</form>
<p class="note"><a href="/setup/facts">No, let me fix the file</a></p>
`,
  });
}

/**
 * The ceiling, checked against what is already on file minus whatever this
 * upload is about to replace. A staff that re-charts the same opponent every
 * week is not filling anything up, and the sentence has to say so, or a coach
 * doing exactly the right thing gets told he is out of room.
 */
async function wouldExceedCeiling(
  env: Env,
  coach: CoachRow,
  rows: CoachFactRow[],
): Promise<string | null> {
  const charted = await chartedOpponents(env, coach.program_id);
  const replacing = new Set(rows.map((r) => r.opponent.toLowerCase()));
  const kept = charted
    .filter((o) => !replacing.has(o.opponent.toLowerCase()))
    .reduce((sum, o) => sum + o.facts, 0);
  if (kept + rows.length <= MAX_PROGRAM_FACTS) return null;
  return (
    `That would put this program at ${(kept + rows.length).toLocaleString("en-US")} charted facts and the ` +
    `ceiling is ${MAX_PROGRAM_FACTS.toLocaleString("en-US")}. Nothing was stored. ` +
    `There ${kept === 1 ? "is" : "are"} ${kept.toLocaleString("en-US")} already on file for other opponents, ` +
    "so either trim this file or clear out an opponent you are done with by uploading a shorter file for him."
  );
}

export async function factsConfirm(env: Env, coach: CoachRow, form: FormData): Promise<Response> {
  let rows: CoachFactRow[] = [];
  try {
    rows = JSON.parse(String(form.get("payload") ?? "[]"));
  } catch {
    return factsPage(env, coach, "Something went wrong reading that back. Upload the file again.");
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return factsPage(env, coach, "Nothing came back from that preview. Upload the file again.");
  }
  // The caps are checked again here and not only at the preview, because the
  // preview's payload is a form field and a form field is an input like any
  // other. The same goes for the shape of every row.
  const clean = parseFacts(toCsv(rows));
  if (clean.problem || clean.rows.length === 0) {
    return factsPage(env, coach, clean.problem ?? "Upload the file again.");
  }
  if (clean.rows.length > MAX_FACT_ROWS) {
    return factsPage(env, coach, `One upload holds ${MAX_FACT_ROWS} rows. Nothing was stored.`);
  }
  const over = await wouldExceedCeiling(env, coach, clean.rows);
  if (over) return factsPage(env, coach, over);

  const { written, opponents } = await replaceChartedFacts(env, coach.program_id, clean.rows);
  return setupHome(
    env,
    coach,
    `Charting saved. ${written} facts on ${opponents.join(", ")}, filed as your staff's own and kept apart from the public data scouting.`,
  );
}

/** The preview payload, back through the same parser it came out of. */
function toCsv(rows: CoachFactRow[]): string {
  const quote = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  return [
    "opponent,pitcher,label,value,n,as_of",
    ...rows.map((r) =>
      [r.opponent, r.pitcher, r.label, r.value, r.n, r.as_of ?? ""].map(quote).join(","),
    ),
  ].join("\n");
}

/* ------------------------------------------------------------------ *
 * Connect
 * ------------------------------------------------------------------ */

export function connectPage(origin: string): Response {
  const url = `${origin}/mcp`;
  return page({
    title: "Connect",
    crumbs: CRUMBS,
    body: `
<h1>Connect Bench Coach to the app you already use</h1>
<p class="lede">One address. Paste it in, sign in with the code you already have, and Bench Coach is there.</p>

<div class="card">
  <p><strong>The address to paste</strong></p>
  <p class="codebox">${escapeHtml(url)}</p>
  <p class="note">That is the whole thing. There is no key to copy, no token to paste and nothing to install.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">Claude</h2>
  <ol>
    <li>Open Settings, then Connectors.</li>
    <li>Choose Add custom connector.</li>
    <li>Name it Bench Coach and paste the address above.</li>
    <li>Press Connect. A sign-in page opens. Use the same email and code you use here.</li>
    <li>Say yes on the page that asks whether to connect it.</li>
    <li>Back in a chat, the connector shows up in the tools list. Ask it something.</li>
  </ol>
  <p class="note">Custom connectors need a paid Claude plan. On the phone app, set the connector up on a
  computer or in the browser first, then it is there on the phone too.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">ChatGPT</h2>
  <ol>
    <li>Open Settings, then Connectors, then Advanced, and turn on developer mode if it is not on.</li>
    <li>Choose Create, or Add custom connector.</li>
    <li>Name it Bench Coach, paste the address above, and pick OAuth as the way to sign in.</li>
    <li>Press Create. A sign-in page opens. Use the same email and code you use here.</li>
    <li>Say yes on the page that asks whether to connect it.</li>
    <li>Start a chat, turn the connector on for that chat, and ask it something.</li>
  </ol>
  <p class="note">Custom connectors need a paid ChatGPT plan, and where the setting lives moves around
  between versions. If you cannot find it, that is the app and not your account.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">Try these first</h2>
  <ul>
    <li>What do you have on file for me?</li>
    <li>Who is next on the schedule and what do we know about them?</li>
    <li>Who on my roster has taken reps at shortstop?</li>
    <li>Draft a note to parents about the bus time Friday.</li>
  </ul>
  <p class="note">If it ever gives you a number without a fact id next to it, ask it where the number came
  from. It is built to tell you it does not have one.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">What it will not do</h2>
  <ul>
    <li>Send anything. Not an email, not a text, not a message in any app. There is no send path in it.</li>
    <li>Write your lineup, or tell you who should start.</li>
    <li>Tell you who is available.</li>
    <li>State a number it did not look up.</li>
    <li>Write down anything about an injury or eligibility. It will answer, and it will not keep it.</li>
  </ul>
</div>
`,
  });
}

/* ------------------------------------------------------------------ *
 * Delete, in two steps
 * ------------------------------------------------------------------ */

export async function deletePage(env: Env, coach: CoachRow): Promise<Response> {
  const [roster, schedule, philosophy, drafts, staff] = await Promise.all([
    getRoster(env, coach.program_id),
    getSchedule(env, coach.program_id),
    getPhilosophy(env, coach.program_id),
    recentDrafts(env, coach.program_id, 100),
    coachesOnProgram(env, coach.program_id),
  ]);
  const others = staff.filter((c) => c.id !== coach.id);
  const mine = drafts.filter((d) => d.coach_email === coach.email);

  /*
   * Two different events wear the same button, so the page has to say which one
   * this coach is about to press. A coach with colleagues on his program is
   * deleting his account, and the staff's files are staying, because they are
   * the other coaches' files too. Only the last one out takes them with him.
   */
  const list = others.length
    ? `<div class="card">
  <p><strong>${escapeHtml(others.length === 1 ? "One other coach is" : `${others.length} other coaches are`)}
  on this program</strong>, so the files below are theirs as well and they are staying:
  ${escapeHtml(others.map((c) => c.email).join(", "))}.</p>
  <ul>
    <li>the ${roster.length} players on the roster: kept</li>
    <li>the ${schedule.length} games on the schedule: kept</li>
    <li>${philosophy ? "the messaging philosophy: kept" : "no philosophy on file"}</li>
    <li>${mine.length} draft message(s) you asked for: deleted</li>
    <li>the record of which tools were called for you: deleted</li>
    <li>your account, so any connector you set up stops working</li>
  </ul>
  <p class="note">If what you want is for the whole program to go, every coach on it has to do this, or say
  the word and it can be done for you.</p>
</div>`
    : `<div class="card">
  <p><strong>You are the only coach on this program</strong>, so the program goes with you.</p>
  <ul>
    <li>${roster.length} players on the roster</li>
    <li>${schedule.length} games on the schedule</li>
    <li>${philosophy ? "your messaging philosophy" : "no philosophy on file"}</li>
    <li>${drafts.length} draft message(s) in the review queue</li>
    <li>the record of which tools were called for you</li>
    <li>your account, so any connector you set up stops working</li>
  </ul>
</div>`;

  return page({
    title: "Delete",
    crumbs: CRUMBS,
    body: `
<h1>Delete everything</h1>
<p class="lede">This removes what is listed below and retires the account. It cannot be undone, and there is
no copy anywhere else.</p>
${list}
<div class="card">
<form method="post" action="/setup/delete">
  <label for="confirm">Type DELETE to confirm</label>
  <input type="text" id="confirm" name="confirm" autocapitalize="characters" spellcheck="false" required>
  <button type="submit" class="danger">Delete everything</button>
</form>
</div>
<p class="note"><a href="/setup">No, take me back</a></p>
`,
  });
}

export async function deleteConfirm(env: Env, coach: CoachRow, form: FormData): Promise<Response> {
  if (String(form.get("confirm") ?? "").trim().toUpperCase() !== "DELETE") {
    return page({
      title: "Delete",
      crumbs: CRUMBS,
      status: 400,
      body: `
<h1>Nothing was deleted</h1>
${banner("bad", "The confirmation box has to say DELETE, exactly.")}
<p><a href="/setup/delete">Try again</a> or <a href="/setup">go back</a>.</p>
`,
    });
  }
  const counts = await deleteCoachData(env, coach.id);
  if (counts.remaining > 0) {
    return page({
      title: "Deleted",
      body: `
<h1>Your account is gone.</h1>
<p class="lede">Removed ${counts.drafts} draft(s) you asked for, your sessions and the record of which tools
were called for you.</p>
<p>The roster, the schedule and the philosophy are still here, because
${counts.remaining === 1 ? "another coach is" : `${counts.remaining} other coaches are`} still on this
program and those are their files too.</p>
<p>Your account is retired and any connector you set up has stopped working.</p>
<p class="note">If you want to start again, ask for a new invite code.</p>
`,
      status: 200,
    });
  }
  return page({
    title: "Deleted",
    body: `
<h1>Done. It is gone.</h1>
<p class="lede">Removed ${counts.roster} roster rows, ${counts.schedule} schedule rows,
${counts.philosophy} philosophy doc, ${counts.drafts} drafts and everything else on file for you.</p>
<p>You were the only coach on this program, so the program went with you. Your account is retired and any
connector you set up has stopped working. Nothing of yours is left here.</p>
<p class="note">If you want to start again, ask for a new invite code.</p>
`,
    status: 200,
  });
}

export { redirect };
