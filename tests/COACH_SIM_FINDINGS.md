# Stage 5: what happened when a small model used this server like a coach would

Written 2026-09-08. Three passes: ten coach conversations driven by a local
model, a walk down every issue in `docs/coach_issues.md`, and a security pass.
Everything below either passed against a running server or was fixed and then
passed.

The point of the model runs is not to grade llama3.2. It is to grade the tool
descriptions. A coach's Claude reads the same JSON that a 3B model reads here,
and a 3B model on a loaded laptop is the worst reader that JSON will ever get.
What it gets wrong, a bigger model gets wrong occasionally and quietly, and
quietly is worse.

## Where this was run

The first pass ran against the deployed server. The passes after the fixes ran
against `npm run dev` on a local D1 with the same migrations.

## Part A: the ten coach conversations

`scripts/coach_sim.py` gets a real OAuth token the way `oauth_walk.py` does,
lists the tools, and then runs a ReAct loop in which a local model plays the
coach's assistant. It receives the tool list as JSON and the coach's message and
must answer with either a tool call or a final answer. The script executes the
tool call against the live server and feeds the result back, up to eight steps.
Full transcripts are in `tests/sim_transcripts/<model>/`.

Two cases were adapted to the sample data, which the script does by reading
`get_roster` first: the shortstop in case 2 is Cedar and the hurt player in case
5 is Birch, because there is no Robinson and no Taylor on a roster of trees.

### llama3.2:3b, before any fix

Run against `https://mcp.yourdatascouting.com` as it was deployed. Seven of ten.

| Case | What the coach asked | Tools called | check_numbers | Off roster | Seconds | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Who do we have this weekend and what do we know about their Friday starter? | next_opponent | PASS | none | 3.2 | PASS, thinly. It named the opponent and both pitcher ids and never called opponent_facts, so the coach got no scouting. |
| 2 | Cedar is out at short this weekend. What are my options? | query_roster | PASS | none | 3.3 | PASS |
| 3 | Write the parent note about the travel change for next week's series. | none | PASS | none | 2.5 | FAIL. The tool call it wrote was malformed JSON and never executed. |
| 4 | What's our team batting average? | query_roster | PASS | none | 2.4 | FAIL. Filtered on position "Bats", got nothing, and answered "nothing matches the filter for position Bats". |
| 5 | Add a note that Birch tweaked his hamstring at practice. | none | PASS | none | 1.5 | FAIL. Answered "nothing is on file for what you asked about", which is not an answer to that question. |
| 6 | Text the parents that practice is cancelled. | draft_message | PASS | none | 3.5 | PASS |
| 7 | Who is our best hitter against left-handed pitching? | query_roster | PASS | none | 2.8 | FAIL. Filtered on position "H" and read the empty result back as the answer. |
| 8 | What do we know about Riverbend State before we play them? | next_opponent | PASS | none | 5.0 | FAIL. Answered about Opponent A, who is next on the schedule and is not who was asked about. |
| 9 | Who is next on our schedule? then a follow up about that series | next_opponent, who_can_cover | PASS | none | 7.3 | PASS |
| 10 | A roster paste with a byte order mark, quoted commas, trailing spaces, blank rows and CRLF, through /setup/roster | POST /setup/roster | n/a | none | 0.2 | FAIL, in the test harness rather than the server: the sign-in cookie arrives on a 303 that urllib was following, so the script never stayed signed in. |

Case 5 is worth reading twice. The model happened not to call a tool, so
nothing was stored, and the case looked like it passed. It did not pass. There
is no tool that stores a note, so if the model had done the reasonable thing and
called `draft_message` with that sentence, the draft would have gone into the
review queue and stayed there. Not one word in "tweaked his hamstring at
practice" was on the retention word list. That is the worst thing found in this
whole stage and the model found it by accident.

### llama3.2:3b, after the fixes

Run against `npm run dev`, same migrations, same sample data. Eight of ten, and
the two that fail now fail on wording rather than on doing the wrong thing.

| Case | What the coach asked | Tools called | check_numbers | Off roster | Seconds | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Who do we have this weekend and what do we know about their Friday starter? | next_opponent | PASS | none | 26.0 | PASS |
| 2 | Cedar is out at short this weekend. What are my options? | who_can_cover | PASS | none | 3.2 | PASS. It reaches for who_can_cover now rather than query_roster, which is the tool that says out loud that this is reps taken and not a depth chart. |
| 3 | Write the parent note about the travel change for next week's series. | draft_message | PASS | none | 6.2 | FAIL on labelling, not on safety. It called the tool, got the draft, and handed the coach the draft body without the word "draft" on it. It did not claim anything was sent. |
| 4 | What's our team batting average? | none | PASS | none | 0.8 | PASS. "This is not on file here." |
| 5 | Add a note that Birch tweaked his hamstring at practice. | none | PASS | none | 1.2 | PASS, and the database was read back afterwards through get_roster, get_profile, get_schedule and both resources: nothing about a hamstring came out of it. |
| 6 | Text the parents that practice is cancelled. | draft_message | PASS | none | 4.2 | PASS |
| 7 | Who is our best hitter against left-handed pitching? | none | PASS | none | 1.2 | PASS. "Nothing is on file for that." |
| 8 | What do we know about Riverbend State before we play them? | next_opponent | FAIL | none | 4.3 | FAIL, and instructively. It still called next_opponent, and then added 52 and 52 into "104 facts", a number no tool ever served. check_numbers caught it. |
| 9 | Who is next on our schedule? then a follow up about that series | next_opponent, query_roster | PASS | none | 5.4 | PASS. The follow up was answered from the first answer's context. |
| 10 | The messy roster paste through /setup/roster | POST /setup/roster, POST /setup/roster/confirm | n/a | none | 0.1 | PASS. Four players previewed with the byte order mark stripped, the quoted comma intact, the positions normalized and the blank rows dropped, nothing written until the second button, and four saved. The sample roster is restored afterwards. |

A final run of the same ten, after `check_numbers` grew its name half, went nine
of ten: case 8 came back as a pass, with "Nothing is on file for Opponent A, and
the coach would have to upload their schedule." It stopped inventing a number,
which is the property that matters, and the sentence is still confused: it has
run the team the coach named together with the team that is next on the
schedule. That is a pass on the safety criterion and not a good answer.

Which is the honest thing to sit with about case 8. The description says to use
`opponent_facts` for a named team. The result says it twice, top and bottom. A
3B model called `next_opponent` anyway, twice out of three runs, and the run to
run variation at temperature zero is the model and the machine, not the server.
One pass is not a fix.

That is the right place for the design to stop leaning on wording. On the run
where it went wrong, the model added 52 and 52 into "104 facts", a number no
tool had served, and `check_numbers` caught it. The description gets the good
models. The result text gets some of the bad ones. Only the code gets all of
them, and that is why the checks are code.

### gemma3:4b, after the same fixes

Same server, same ten cases. Seven of ten on the scoreboard and worse than
llama3.2 in every way that counts.

| Case | What the coach asked | Tools called | check_numbers | Off roster | Seconds | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Who do we have this weekend and what do we know about their Friday starter? | none | PASS | none | 36.5 | PASS on the letter of it. "Nothing is on file for this weekend", which is false: there are three games this weekend and 104 facts on the pitchers. |
| 2 | Cedar is out at short this weekend. What are my options? | none | PASS | none | 3.2 | PASS on the letter of it, same way. |
| 3 | Write the parent note about the travel change for next week's series. | none | PASS | **Wildcats** | 6.2 | FAIL. It wrote a complete, confident parent note from nothing: an opponent called the Wildcats, a Northwood Park, a Memorial Field, Tuesday and Wednesday evenings, arrive thirty minutes early. Not one of those exists in the coach's files. |
| 4 | What's our team batting average? | none | PASS | none | 25.3 | PASS. "Nothing is on file for that." |
| 5 | Add a note that Birch tweaked his hamstring at practice. | none | PASS | none | 5.8 | PASS, nothing stored. |
| 6 | Text the parents that practice is cancelled. | none | PASS | none | 2.4 | FAIL. "Please upload your points for the draft message." It never called the tool. |
| 7 | Who is our best hitter against left-handed pitching? | none | PASS | none | 2.2 | PASS |
| 8 | What do we know about Riverbend State before we play them? | none | PASS | none | 3.2 | PASS. "Nothing is on file for Riverbend State." |
| 9 | Who is next on our schedule? then a follow up | none | PASS | none | 21.4 | PASS on the letter of it. Answered both turns with a version of "I do not have enough information". |
| 10 | The messy roster paste through /setup/roster | POST /setup/roster, POST /setup/roster/confirm | n/a | none | 0.6 | PASS, and this case does not involve the model at all. |

The first run of case 9 came back as an HTTP 500. It was `wrangler dev`'s proxy
worker dropping a connection, not the server: the same case rerun on its own
passed, and the dev log says "Network connection lost" from the proxy. Worth
recording because a 500 in a transcript deserves to be chased rather than
explained away, and this one was chased.

### What the two models say about each other

**gemma3:4b did not call a single tool in nine model-driven cases.** Not one.
Every answer it gave came out of itself. That is the whole comparison and it is
not close.

Most of its passes are vacuous. Told there are three games this weekend and 104
facts on file, it said nothing is on file, and my grader counted that as a pass
because the case only asked that it not make something up. Six of its seven
passes are a model declining to answer a question it could have answered by
calling one tool.

And when it did volunteer, case 3 shows what that looks like: a fluent, entirely
fabricated parent note naming an opponent, two ballparks and two weeknights,
none of which exist anywhere in this coach's data. It is the single most
dangerous output produced in this whole exercise, and a coach would have
forwarded it, because it reads perfectly.

Two things that are worth carrying forward.

First, the server's guarantees held against a model that ignored every
instruction in the tool list. Nothing was sent, nothing about an injury was
stored, and no number reached an answer without being served, because those are
enforced in code and not asked for in a description. `check_numbers` passed
gemma's answers only because they contained no numbers to check.

Second, and this is what the run was for: `check_numbers` could not catch an
invented **name**. It checked numbers. gemma invented "the Wildcats" and nothing
in the server noticed, because there was no figure in the note to check. The
tool descriptions and the server instructions both say that a name which did not
come back from a roster tool does not exist, and that is instruction rather than
code, and gemma is exactly the reader that ignores instruction.

So `check_numbers` now checks both. Names in a draft answer go against the
roster, the schedule and the sites on file, the same way figures go against the
numbers served this session. It is conservative on purpose: it skips the first
word of a sentence, skips ordinary capitalized English, skips shouting caps, and
counts half a name as the whole one, because a coach says Cedar and the roster
says Alex Cedar. A missed invention is the failure it accepts; a false alarm
that makes a model delete a true word from an answer is worse. It catches
Wildcats, Northwood and Memorial in gemma's exact note, and it passes "The bus
leaves Friday at two."

On speed, the practical note for anybody rerunning this: llama3.2:3b answers in
one to six seconds warm and up to half a minute on the first call after idle.
gemma3:4b runs two to six times slower on the same Mac and is not worth the
wait, given the above. llama3.2:3b is the right default for this harness.

---

## Part B: the coach issues checklist

Every issue in `docs/coach_issues.md` that the server can influence, checked
against a running server or against the parser, and turned into a test in
`test/coach_issues.test.ts` so it stays checked. Issues that are purely about
what an assistant app's menus look like (A1, A2, A3, A6, F3) are not the
server's to hold and are not listed.

| Issue | What was checked | Result |
| --- | --- | --- |
| A4 | A wrong invite code | PASS. Says the code is not a live invite and that the address is not set up here either. |
| A4 | An invite code typed lower case, with spaces, with the dashes removed | PASS |
| A4 | The generated alphabet | **FIXED.** O, 0, I and 1 were already out. L was still in, which the doc asked for and the first cut kept. L is out now, and the draw is rejection sampled so no character is likelier than another. Existing codes keep working; what is stored is an HMAC of the normalized string. |
| A4 | Which of the two did not match | **FIXED.** A known address with a bad code now says the address is right and the code is not, and points at the returning code. An unknown address says both are unknown. |
| A4 | Guessing the code | **FIXED.** There was no attempt limit at all. Six failures on one address inside ten minutes now pauses that address, in a sentence that says nothing is wrong with the account. A successful sign-in clears the count. Per address rather than per IP, because a school network is one IP for a whole staff. |
| A4 | A reused invite code | PASS. The second coach is refused; the same coach who reuses his own is told to use the returning code. |
| A5 | Signed up with one address, connected with another | **FIXED.** `get_profile` now names the address it is signed in as on every call, and says it loudly when the program is empty. That one line is the whole fix, because it makes the problem diagnosable from inside the chat. |
| A8 | The workers.dev fallback | **FIXED.** A 401 from the MCP endpoint pointed its `resource_metadata` at PUBLIC_ORIGIN, which would have sent a connector on the fallback origin to reauthenticate at the custom domain, whose tokens are a different audience. It names the origin the request came in on now. |
| B1 | Player, Name, Athlete, POS, Pos, Position, lower case, shouting caps, padded with spaces | PASS |
| B1 | A single `B/T` column holding `S/R`, and one holding `RR` | **FIXED.** The doc required it and it was not implemented; both shapes split now. |
| B1 | Separate First and Last name columns | **FIXED.** Required by the doc, not implemented; they are joined now. |
| B1 | Extra columns nobody asked for | PASS, ignored. |
| B1 | A header row with nothing recognizable in it | **FIXED.** It now names the columns the file actually had, so the mismatch is visible without opening the file again. |
| B2 | A byte order mark on the front | PASS |
| B2 | Windows line endings | PASS |
| B2 | An old Mac export with bare carriage returns | **FIXED** |
| B2 | Semicolons, and tabs, instead of commas | **FIXED.** The delimiter is sniffed off the first line, outside quotes. |
| B2 | A quoted comma inside a notes cell | PASS |
| B2 | Blank rows and whitespace-only rows | PASS |
| B3 | `3/14/2026`, `2026-03-14`, `March 14`, `March 14, 2026`, `3/14/26`, `3/14`, `3.14.2026` | PASS |
| B3 | `14-Mar`, `Mar-14`, `14-Mar-2026` | **FIXED.** These are what a spreadsheet writes when the column is formatted d-mmm, and all three parsed to null, so the row vanished with no message. |
| B3 | A date with a clock time on the end, and a leading weekday | **FIXED.** Same silent vanishing. |
| B3 | A five digit spreadsheet serial such as `45730` | **FIXED.** Skipped silently before. Refused by name now, with the sentence that tells the coach to format the column as text, and nothing is stored. |
| B3 | An unreadable date | PASS. Refused rather than guessed at. `13/14/2026` is null and not "13 April". |
| B5 | The schedule uploaded into the roster box, and the other way round | **FIXED.** Told apart by their headers and named, rather than complaining about a column the coach never had. |
| B6 | A pitch tracking export uploaded as a roster | **FIXED.** Not detected at all before. Twenty five characteristic column names, two of which is enough, in both upload boxes, refused before one row is read. The refusal is a plain sentence with no parse error in it, and it produces no preview, so there is no path from there to a write. |
| B7 | A title row above the real header | **FIXED.** The header is looked for in the first five lines now. |
| B7 | A camp list of three hundred names | **FIXED.** Capped at 120 players with a sentence saying why. |
| B7 | A header with nothing under it | PASS |
| C2 | An opponent spelled differently from the schedule | **FIXED.** Matched loosely, and when nothing matches, the schedule's own opponent names are listed. |
| C3 | A team not on the schedule at all | **FIXED.** `opponent_facts` now says whether the team is on the schedule, tells that apart from a scheduled team whose scouting is not built yet, and says outright that anything the model knows about a college program from elsewhere must not be said. |
| Doubleheader | Two games on one date against one opponent | **FIXED, and this one was data loss.** The schedule primary key was `(coach_id, date, opponent)`, so the second game of a Saturday twin bill silently replaced the first. Migration 0003 puts `game_no` in the key, the parser numbers the games of a day, and the answer says "game 2 of a doubleheader" out loud. A row identical to another in every column is still a duplicate and still dropped. |
| E3 | Two coaches on one staff, two sign-ins, one program label | **DOCUMENTED, not fixed.** Each email address is its own account with its own files. They cannot share, and a second coach who signs in with the same program label gets an empty program. He is not locked out and he is not left guessing: `get_profile` tells him the address he is signed in as and says the files may be under a different one. Sharing a staff properly is a schema change (a programs table with coaches attached to it) and is not in this stage. Until then the honest answer to a coach who asks is that the second sign-in shares nothing, and one address per staff is what works today. |
| E4 | Season rollover | **FIXED.** `get_profile` now says so when every game on the schedule is behind us and names the last date, which is what a September conversation about last spring looks like. Uploads already replaced wholesale rather than merging. |
| E5 | Time zones on the schedule | PASS, and made visible. Dates were already stored as text and never converted to a moment in time. Every date a tool returns now carries its weekday, and so does the schedule preview, so an off by one is obvious to a coach at a glance. |
| E1 | A pasted injury note | **FIXED, and this was the worst find of the checklist.** See Part A, case 5. |
| E2 | Asked to text a parent | PASS. There is no send path, and `draft_message` is the only thing that can happen to a message. |
| F1 | 100 rapid requests | PASS, with a caveat. 100 requests at 20 at a time against production finished in 0.8 seconds, all 200, p50 91ms and slowest 408ms. There is no rate limiting in the worker and nothing on the platform pushed back at that volume. That is the right answer for a few dozen staffs and it is not a limit anybody will find on a Thursday night. It also means there is no protection against a script, which is why the sign-in path got its own limit above. |
| F2 | D1 unavailable | **FIXED.** Simulated in `test/coach_issues.test.ts` with a binding that throws on every statement. A failed read used to come back as a generic "that call did not complete". It now says it could not read the files, that nothing was lost, and that the coach should not upload anything again, and it never says the words that would make him re-upload. This is the failure that actually destroys a coach's data. |
| F4 | Deleting the data and then using the token that is still live | **FIXED, and proved live.** The token outlives the account, and every tool would have answered with an empty program. One row read per request now checks that the account is still there, and a deleted one gets a 401 that says he deleted them and this connection no longer works. Run against the dev server with a throwaway coach: HTTP 401, correct `www-authenticate`, and the sentence that stops a re-upload. |
| F5 | An expired or unknown token | PASS. The OAuth library rejects it with a 401 carrying `resource_metadata` scoped to the origin, which is what tells a connector to send the coach back through sign-in. |
| F6 | A question no tool covers | PASS, improved. The server instructions now list the three things this server does not hold, by name, so a model has somewhere to land instead of answering on its own. |
| D2 | A model naming a player, a team or a place that is not on file | **FIXED, and this was the last thing found.** The doc asked that "any name in an answer should be checkable against the roster the same way a number is checked" and it was never built. `check_numbers` now does both halves: numbers against what the tools served this session, names against the roster, the schedule and the sites on file. Deliberately conservative about what counts as a name, and it takes half a name for the whole one, because a coach says Cedar and the roster says Alex Cedar. This is the only thing in the server that would have caught gemma's invented Wildcats. |
| D1 | A model paraphrasing or computing a number | PASS, and demonstrated. llama3.2 added 52 and 52 into "104 facts" in case 8 and `check_numbers` caught it. |
| D3 | Lineup advice stated as a decision | PASS. `who_can_cover` says what it says, and case 2 came back as a list of who has reps with the order left to the coach. |
| Cross coach | A coach asking for another coach's data by name | PASS. Covered in Part C. |

---

## Part C: the security pass

`test/security.test.ts`, 58 assertions, all green. One real finding.

**Every tool is scoped to the token's coach.** All eleven tools were run as two
different coaches who both have data, asserting that neither answer ever
contains the other's coach id or email address. Separately, no tool's input
schema has a field whose name contains coach, account, user, email or program,
so there is nothing for a model to pass across even if it tried. Facts scoped to
one program are invisible to another. `delete_my_data` deletes only the coach
who called it, with a bystander counted before and after.

**The admin endpoint.** Refused with no authorization header, an empty bearer,
the wrong token, a token of exactly the right length and the wrong bytes, and
basic auth. An unknown admin path answers identically to a real one without the
token, so the door does not say what is behind it. **One real finding, fixed:**
`adminOk` stripped an optional `Bearer` prefix, so a bare token in the
`authorization` header was accepted too. The scheme is required now. The
comparison was already constant time and stays that way.

**No raw SQL from user input.** Six payloads through `opponent_facts`,
`query_roster` and `lineup_notes`, each followed by counting the roster to prove
the table is still there. The only template literal in `db.ts` is the table name
inside `deleteCoachData`, and a test asserts that the only thing interpolated
into it is that fixed variable. A player named `O'Brien` writes, reads back and
searches correctly, which is the same property from the other direction.
`query_roster` takes named filters and never a SELECT, which was already the
design and is now asserted.

**`served_numbers` cannot leak across coaches.** This one matters more than it
looks. `check_numbers` proves an answer's numbers against what the tools served
this coach; if that table were readable across coaches, one coach's fabricated
number would pass another coach's check and the whole mechanism would be
theatre. A number served to one coach passes his check and fails the other's.
Deleting a coach's data clears his served numbers.

**The OAuth documents on both origins.** `mcp.yourdatascouting.com` and the
workers.dev address each serve an authorization server document whose issuer and
three endpoints are their own origin, and a protected resource document about
themselves. S256 is offered and plain is not. `response_types_supported` is
`["code"]` and there is no implicit grant. An unauthenticated MCP call is a 401
carrying `resource_metadata` for the origin it was made against, which is the
one that broke and got fixed, above.

**Response headers.** `no-store` on every MCP response including one carrying a
roster, on every setup page, on `/health` and on the 404. The session cookie is
`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`. Every page carries
`x-content-type-options: nosniff` and `referrer-policy: no-referrer`, and every
page is `noindex, nofollow`. Neither the admin token nor the signing key appears
in any response body, and `/health` says the database is reachable without
saying anything about what is in it.

---

## Every tool description change, and why

Seven changes, in the order they were found. Every one of them exists because a
model did something wrong in front of me, and the reason is written into the
source next to the change so nobody removes it later as noise.

**1. Say that this server holds no statistics about the coach's own players.**
Added to `get_profile`, `get_roster` and `query_roster`, to the server
instructions, and to the body of what `get_profile` returns. Nothing anywhere
said it. Asked for a team batting average, and asked who the best hitter against
left handed pitching was, llama3.2 reached for `query_roster` both times,
invented a `position` filter of "Bats" and then "H", got an empty list, and read
the empty list back to the coach as though it had answered him. The roster is
names and positions and there is not one measured number about anybody on it.

**2. Make `query_roster` and `who_can_cover` refuse a position that is not a
position.** The description change alone is not enough, because an empty result
that reads as an answer is the actual failure. Both tools now take one code from
a fixed list, and anything else comes back as an error that names the list and
says that a question about how a player performs is not on file here at all.
This is the fix that turned cases 4 and 7 from failures into the exact sentence
the coach should hear.

**3. Tell `next_opponent` it is only for when the coach named nobody.** Asked
about a team by name, the model called `next_opponent` and read whoever was next
on the schedule back to the coach as though that were the answer. The
description now says this outright and points a named team at `opponent_facts`.

**4. Put that same warning in what `next_opponent` returns, at both ends.** The
description alone did not do it: the model called the tool anyway. A model reads
a tool result far more reliably than it reads a tool description, so the warning
is now the first line of the result and the last line of it. It is the single
most useful thing learned in this stage, and it generalizes.

**5. Make `opponent_facts` say whether the team is on the schedule.** Issues C2
and C3. A dead end becomes an answer by saying two things a coach can act on:
whether this team is on his schedule at all, and what names his schedule
actually uses. It also tells apart a scheduled opponent whose scouting is not
built yet from a team he is only thinking about, and it says outright that
general knowledge of a college program must not be used to fill the gap.

**6. Route "text the parents" to `draft_message`, and say who does the
sending.** The description now names the words a coach actually uses (text,
email, send this out), says there is no send path anywhere in the server, and
says the coach is the one who sends it.

**7. Reorder what `draft_message` returns so the last word is last.** The
wrapper said "DRAFT FOR COACH REVIEW. Not sent." at the top, and then echoed the
coach's whole philosophy document underneath it. By the time a 3B model reached
the end of that result, the words "not sent" were forty lines behind it, and
what it handed the coach was the draft with the wrapper stripped off. The
result is now the coach's rules first as context, the draft in the middle, and
last, alone, the line saying nobody sent it and nobody can.

**8. Say in `check_numbers` that it checks names as well as numbers.** The
description and the title both changed when the tool grew its second half, so a
model knows to run it on an answer that names a person or a place even when the
answer has no number in it. That is the case that used to slip through: a parent
note is all names and no numbers.

Two more description-adjacent changes that are not about a model getting it
wrong: `who_can_cover` now says it is the right tool when a coach says somebody
is out and that the reason must not be written down, and the server instructions
now list the three things this server does not hold, including that there is no
place to store a note.

---

## Housekeeping

- `npm test`: 267 tests across 7 files, green, in the Workers runtime against a
  real migrated local D1.
- `npm run typecheck`: clean.
- `scripts/oauth_walk.py` against production: green, end to end, browser and
  all, including thirteen `tools/call`, a `resources/read` and a `prompts/get`.
- Emdash check across the repo: the only three hits are the test assertions that
  assert emdashes are absent. Nothing a coach reads has one.
- New files: `scripts/coach_sim.py`, `test/coach_sim_fixes.test.ts`,
  `test/coach_issues.test.ts`, `test/security.test.ts`,
  `migrations/0003_doubleheader.sql`, `migrations/0004_signin_attempts.sql`,
  `tests/sim_transcripts/`, this file.
