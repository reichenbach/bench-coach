# Bench Coach: things that will go wrong, and what to do about each

Aligned with the deployed server on 2026-09-08, and again the same day after the coach simulation and the upload pass, which between them closed thirteen of these. Aligned again on 2026-09-16, when the shared program landed and closed E3, which had been the top of the open list, and once more the same day when a staff became able to upload its own charting, which closed C4. Internal. Everything we could imagine going wrong.

Each entry has: what the coach sees, why it happens, what the server actually does about it today, what is still open, what the coach does on his side, and the exact sentence to send him. The send sentences are written to be pasted into an email with no editing, and every one of them has been checked against what the server really does. Where a fix was planned and did not ship, it says so under **Still open** rather than being written as if it were done.

Facts this file assumes, all verified against the deployed worker:

- The connector address is https://mcp.yourdatascouting.com/mcp, with the workers.dev address as the fallback, and the setup pages are at https://mcp.yourdatascouting.com/setup.
- Sign in is an email plus a code. The invite code works once; after that the coach uses the returning code he was shown on screen exactly once. Nothing is ever emailed by the server.
- The setup pages are /setup, /setup/signin, /setup/roster, /setup/schedule, /setup/facts, /setup/philosophy, /setup/connect, /setup/delete and /setup/signout. /setup/connect reads without signing in.
- The eleven tools are get_profile, get_roster, query_roster, get_schedule, next_opponent, opponent_facts, who_can_cover, lineup_notes, draft_message, check_numbers and delete_my_data.

---

## A. Getting connected

### A1. The connector option is not in their app at all

- **What the coach sees:** He goes looking for Connectors and there is no such thing, or there is a list of apps with no way to add one.
- **Cause:** A free assistant account on the ChatGPT side cannot do this at all, and developer mode there is web only. On the Claude side he may be looking on his phone, where adding a connector is still in beta, or he may be under the wrong settings section.
- **What the server does:** /setup/connect prints the address and the numbered menu path for both apps, and it is readable without signing in, so it can be linked to a coach who is stuck. The help page carries the same steps plus both official documentation links.
- **Their fix:** Get on a computer, on a paid account, and follow the path for the app he is actually in.
- **Send:** Adding the connector has to be done once on a computer, not on your phone, and on ChatGPT it needs a paid plan. Tell me which app you are in and I will send you the exact clicks for that one.

### A2. He is on a team or enterprise assistant account and cannot add anything

- **What the coach sees:** The add button is missing or greyed out, or it says his administrator has to approve this.
- **Cause:** On team and enterprise plans only an account owner can add a connector for the organization. If the school bought the account, the coach is not the owner.
- **What the server does:** Nothing. This is entirely on the assistant's side.
- **Their fix:** Forward the request to whoever administers the account, or use a personal account instead.
- **Send:** Your account is a team account, so whoever owns it has to add the connector once before you can turn it on. Forward them this address and this page and it takes them two minutes, or sign in with a personal account and do it yourself.

### A3. The sign in window goes in a circle on an iPhone

- **What the coach sees:** He taps connect, a sign in page appears, he enters his code, and he lands back at the same sign in page.
- **Cause:** The phone opens the sign in in a separate browser view that does not hand control back to the app.
- **What the server does:** The sign in form posts straight to /authorize and, on a returning code, goes directly to the consent screen and then to the app's redirect. The only page that can appear in between is the write-this-code-down page, and that one only ever appears on a first sign in. The setup session cookie is HttpOnly, Secure, SameSite=Lax, first party, and nothing in the OAuth flow depends on a third party cookie.
- **Still open:** There is no detection of a second arrival at sign in from the same browser, and no per-loop logging with the user agent. The audit table records tool calls, not sign in attempts.
- **Their fix:** Stop, go to a computer, add it there once, then open the phone app and turn it on under the plus menu.
- **Send:** That loop is the phone browser dropping the sign in, and it is a known one. Add the connector once on a computer, then open the app on your phone and it will already be there under the plus button. You will not have to sign in again on the phone.

### A4. The code does not work

- **What the coach sees:** It refuses a code he copied straight out of the email.
- **Cause:** Almost always one of two things. The invite was already spent, because an invite works exactly once and he has signed in before, in which case the server wants his returning code. Or the email address he typed is not the one the account was made under.
- **What the server does:** Codes are compared with case, dashes and spaces stripped, so none of those can cause this. Generated codes contain no O, I, zero or one at all. The two failures give different sentences: an address that already exists with a code that does not match says so, and an unknown address with a dead invite says the code is not a live invite and that each invite works once. The stored code is an HMAC compared in constant time.
- **Closed since:** failed attempts are counted per address, and six failures in ten minutes pauses that address for about ten minutes, with a sentence saying so rather than a silent refusal. The generated alphabet also lost the letter L, which the first cut had kept alongside the other lookalikes.
- **Their fix:** Use the returning code if he has signed in before, check the email address, or ask for a new code.
- **Send:** Dashes, spaces and capitals do not matter, so it is one of two other things. If you have signed in before, the invite is already spent and the code you want is the returning one you were shown on screen. If that is gone, say so and I will issue you a new one in a minute. Also check that the email you typed is exactly the one the account was made under.

### A5. He signed up with one email and connected with another

- **What the coach sees:** It connects fine and then says it has no roster on file, when he knows he uploaded one.
- **Cause:** Two accounts. He uploaded under his school address and connected under a personal one. Each email address is its own account with its own files.
- **What the server does:** Closed by the coach simulation pass. get_profile now prints the line "Signed in as <address>. Everything below belongs to that address and nothing else." When the account is completely empty it goes further and says so in as many words: either nothing has been uploaded, or the coach uploaded under a different address than the connector signed in as, and it tells the assistant to say the address out loud before saying the files are empty.
- **Their fix:** Sign out of the connector, sign back in with the address he uploaded under.
- **Send:** You have two accounts, one with your files and one connected to your assistant. Remove the connector, add it again, and sign in with the address you used on the upload page and everything will be there.

### A6. He added the connector but never turned it on in the chat

- **What the coach sees:** The assistant answers his roster question with something generic and made up, or says it does not have access to his roster.
- **Cause:** Adding a connector and enabling it in a conversation are two different actions. Every assistant makes this mistake possible.
- **What the server does:** Nothing it can do; the server never sees the request. The connect page and the help page both make enabling it in the chat its own numbered step.
- **Their fix:** Open the plus menu next to the message box, find the connector list, and switch Bench Coach on for that conversation.
- **Send:** There are two switches. You added it in settings, and now you have to turn it on inside the chat with the plus button next to where you type. Once it is on, ask it what do you have on file for me and it will answer from your files.

### A7. The address was pasted with the path missing or a character short

- **What the coach sees:** The app says it cannot reach the server, or it adds and then finds no tools.
- **Cause:** He typed the address rather than pasting it, or his mail app broke the line in the middle.
- **What the server does:** The bare domain redirects to /setup, which is a readable page rather than an error. /setup/connect prints the full address on its own line in a code box, and it prints the canonical address even when he reached the page some other way.
- **Their fix:** Paste the whole address including the last part.
- **Send:** The address has to end in /mcp. Copy this whole line in one go and paste it in without typing any of it.

### A8. The first address is blocked and he needs the fallback

- **What the coach sees:** Cannot reach the server, from one network but not another.
- **Cause:** A school network or a filter that does not like a new subdomain, or a domain issue on our end.
- **What the server does:** Both origins are live and each one serves its own self consistent OAuth metadata, so either works end to end.
- **The catch, and it matters:** the access token is bound to the exact origin the connector was set up against. A connector added on one address will not work if the other address is pasted into it later. Moving between the two means removing the connector and adding it again.
- **Their fix:** Try the second address from the invite email, or try off the school network.
- **Send:** Try the second address in your invite email; it is the same server on a different name and it usually gets past a school network. One thing to know: whichever address you set it up with is the one it stays on, so if you switch, remove the connector and add it again with the new address.

---

## B. The files

### B1. The column headers do not match

- **What the coach sees:** The upload is refused, or a column he expected is empty.
- **Cause:** Every staff names its columns differently. Name, Player Name, POS, Game Date, Opp, H/A.
- **What the server does:** Headers are matched case insensitively with punctuation and spaces removed, against a list of aliases: player, player name, name, athlete, last name for the player column; positions, position, pos, primary position; bats, b, bat, hits; throws, t, throw; notes, note, comment, comments. On the schedule: date, game date, day, when; opponent, opp, vs, versus, team, against; site, home away, location, where; travel, bus, trip; notes, note, comment, comments, time. Column order does not matter and extra columns are ignored. When the player column, or the date or opponent column, cannot be found, the page says exactly which one is missing and nothing is written.
- **Closed since:** a combined B/T column is split into bats and throws, and separate first name and last name columns are joined into a player name. Both were written down here as if they worked and neither did.
- **Still open:** no blank template to download from the setup page. The site help page carries two; the setup page does not link to them yet.
- **Their fix:** Rename the header row, or paste the rows into the template from the help page.
- **Send:** It reads most of the usual spellings on its own, so send me the first two lines of your file and I will tell you which column it cannot see. Or paste your rows into the template on the help page and save that as CSV; it takes a minute and it always works.

### B2. The spreadsheet program produced a CSV that will not read

- **What the coach sees:** The upload fails, or the first column name comes back with strange characters in front of it.
- **Cause:** A byte order mark at the front, a regional setting that uses semicolons, or a workbook with several sheets renamed to .csv.
- **What the server does:** The byte order mark is stripped before parsing, always. Carriage returns are handled, so a Windows or old Mac export reads. Quoted fields with commas and doubled quotes inside them are handled, which is what a Notes column produces. Blank lines are dropped.
- **Closed since:** the delimiter is sniffed off the first line and comma, semicolon and tab all read, which covers the regional setting and the block pasted out of a table. Bare carriage return line endings from an old export read too.
- **Still open:** no workbook detection by magic bytes. A renamed multi sheet workbook still produces a parse failure rather than a sentence about saving as CSV.
- **Their fix:** Save again, choosing comma separated values, with one sheet.
- **Send:** Your spreadsheet saved that one in its own format, or with semicolons instead of commas. Open it, choose Save As, pick comma separated values, one sheet, and send that up instead.

### B3. The spreadsheet mangled the dates

- **What the coach sees:** The schedule shows games in the wrong month, or a game is missing.
- **Cause:** A spreadsheet turns a typed date into its own internal number and then writes whatever the display format was.
- **What the server does:** It accepts 2027-03-14, 3/14/27, 3/14, Mar 14 and 14 March 2027, and stores every one of them in the year first shape, so a schedule sorts as a string and never as a guess. A two number date is read American style, month first. A date with no year takes the year from the box on the upload page. A date it cannot read at all makes the row skip, and the count of skipped rows is shown. Every upload is two steps: the parsed schedule is shown back as a table and nothing is written until he presses Save.
- **Closed since:** 14-Mar and Mar-14, which is what a spreadsheet writes when the column is formatted d-mmm, both parse now, and so does any of the accepted shapes with a clock time on the end. A five digit spreadsheet serial is recognized for what it is and refused by name, with the sentence telling him to format the column as text, instead of the row vanishing quietly.
- **Closed since:** every date a tool returns now carries its weekday, as "2027-03-14 (Sunday)", read straight off the three numbers without ever making a timestamp. A wrong date is now obvious rather than merely visible.
- **Their fix:** Format the date column as text in the year first shape and save again, and read the preview table before saving.
- **Send:** Your spreadsheet rewrote the dates when it saved. Format that column as text in the shape 2027-03-14 and save it again. When you upload, it shows you the whole schedule before it saves anything, so read that list and if a date is wrong there, fix the file rather than saving it.

### B4. The spreadsheet dropped a leading zero or changed a name

- **What the coach sees:** A note or a value comes back changed.
- **Cause:** Automatic type conversion in the spreadsheet, before the file ever reaches us.
- **What the server does:** Every field is read and stored as text and nothing is converted. The parsed roster is shown back on screen before it is saved.
- **Their fix:** Format the column as text before typing into it.
- **Send:** That change happened in your spreadsheet before the file ever got here. Format that column as text and retype the value and it will hold.

### B5. Two files uploaded in the wrong slots

- **What the coach sees:** The roster upload complains that it cannot find a player column.
- **Cause:** Roster uploaded to the schedule box and the other way round.
- **What the server does:** It names the missing column, which is a strong hint but not the answer.
- **Closed since:** each parser knows the header names that only ever belong to the other file, so a roster in the schedule box is named as a roster and the other way round.
- **Their fix:** Upload them the other way round.
- **Send:** Those two files went in the opposite boxes. Put the roster in the roster box and the schedule in the schedule one and you are set.

### B6. He uploaded an export from his tracking system

- **What the coach sees:** Either a refusal about a missing player column, or, if the export happens to have a name column, a roster full of rows that are not players.
- **Cause:** He read scouting and assumed we wanted his pitch data. Reasonable assumption, wrong product.
- **What the server does:** Closed, and it is now code rather than a request. Both upload boxes check the header row against the column names only a pitch tracking export has, and refuse the file before a single row is read. Nothing is parsed and nothing is stored. The refusal says what the file is and what a roster looks like instead. The upload page says the same thing above the file picker.
- **Their fix:** Upload the roster and schedule instead.
- **Send:** It refused that one on purpose. Bench Coach does not take tracking exports, and it turned that file away before it read a row of it, so nothing of it is stored. What it wants is the roster and the schedule, which are the two small files described on the setup page.

### B7. A roster with three hundred rows, or one row

- **What the coach sees:** A long roster, or an upload that says it read a header and no players.
- **Cause:** A camp list uploaded instead of a roster, or a file whose real header row is on line four under a title.
- **What the server does:** A file with fewer than two rows gets a plain sentence saying it has a header and no players. Duplicate player names are skipped and counted. The preview shows every row before anything is saved, so a three hundred row camp list is visible before it lands.
- **Closed since:** the header row is looked for in the first five lines rather than assumed to be the first, so a title across the top of a file is fine. A roster over 120 rows is refused as a camp list and a schedule over 200 as more than one season, each with a sentence saying which.
- **Their fix:** Delete the title rows above the headers and the names who are not on the team.
- **Send:** That file has your title across the top before the column names. Delete the rows above the header line and save it again.

### B8. A doubleheader

- **What the coach sees, before this was fixed:** He uploads a schedule with two games against the same team on the same Saturday and one of them is gone.
- **Cause:** The schedule was keyed by coach, date and opponent, so the second game of a twin bill overwrote the first and nothing said so. A doubleheader is not a duplicate row and treating it as one loses a real game off a real schedule.
- **What the server does:** Fixed by migration 0003, which puts a game number in the key. The parser numbers the games of a day as it reads them, and every answer that mentions the second one says "game 2 of a doubleheader" out loud, so the coach can see that both are there.
- **Their fix:** Nothing. Put both rows in the file the way you would write them.
- **Send:** Both games are in there. It counts the second one as game 2 of a doubleheader and says so when it reads the schedule back, so if you only see one game listed, tell me and I will look at your file.

---

## C. Names and matching

### C1. Roster names do not match the public data

- **What the coach sees:** He asks about one of his own players against an opponent and gets nothing about that pairing.
- **Cause:** He wrote Alex and the public record says Alexander.
- **What the server does:** Roster answers come from his own file only, so a roster question is never affected. The opponent facts on file are about opponent pitchers, keyed by a pitcher id such as OPP-11, and are never joined to his own player names, so there is no fuzzy match anywhere in the server to get wrong.
- **Their fix:** Nothing on the roster side.
- **Send:** It answers about your players out of your own file, so the spelling only has to match how you typed it. What it will not do is match your hitters against another team's data; the opponent numbers are about their pitchers, on their own.

### C2. Opponent named differently in the schedule than in the question

- **What the coach sees:** He asks about a team by its nickname and gets nothing on file.
- **Cause:** The schedule says one thing, the coach says another.
- **What the server does:** Fact lookup is case insensitive but exact otherwise. What changed in the simulation pass is the answer when it misses: opponent_facts now says whether that team is on his schedule at all, prints the opponent names his schedule actually uses, and when one of those names contains or is contained by what he asked for, names it and asks whether it is the same team. Case, spacing and punctuation are ignored in that comparison, so "St. Mary's" finds "st marys". The dead end is now an answer he can act on.
- **Still open:** The loose comparison is used to explain a miss, not to serve facts. Facts themselves still need the name spelled as it is in the schedule.
- **Their fix:** Use the name as it appears in the schedule file, or fix the file.
- **Send:** It only knows the opponent names in your schedule file, spelled the way you typed them there. Ask again with that spelling, or send me the file and I will tell you what it has.

### C3. He asks about a team not on the schedule at all

- **What the coach sees:** Nothing on file for that team.
- **Cause:** A tournament opponent, a scrimmage, or a team he is thinking about for next year.
- **What the server does:** opponent_facts says plainly that nothing is on file for that opponent, says in the same breath whether that team is even on his schedule, lists the opponents that do have facts, and tells the assistant in the tool result itself to say so rather than describing the team from general knowledge, adding that anything it knows about a college program from outside this server does not count and must not be said. The server instructions repeat the same rule. next_opponent now also tells the assistant not to use it when the coach named a team, because answering a question about a named team with whoever happens to be next is the failure that looks most like a correct answer.
- **Their fix:** Add the game to the schedule and upload it again.
- **Send:** That opponent is not in the schedule you uploaded, so it has nothing to work from. Add the game to the file and upload it again and it will pick them up.

### C4. His staff charted the opponent itself and has numbers we do not

- **What the coach sees:** He sat behind the backstop with a clipboard for a whole start, and the only numbers Bench Coach will quote are the ones somebody else computed. A high school staff hits this immediately, because for most of the teams on a high school schedule there is no public play by play at all, and charting it themselves is the only scouting that exists.
- **Cause:** Until 2026-09-16 the single door into opponent_facts was `POST /admin/opponent_facts`, which is a bearer token and the operator's own machine. A staff had no way in that did not go through the operator.
- **What the server does:** /setup/facts, a third upload box next to Roster and Schedule, in the same two steps: the server parses the file, shows a preview table, and writes nothing until the coach presses the second button. Columns are opponent, pitcher, label, value and n, all required, plus an optional as_of. Team in the pitcher column carries a note about the whole club rather than one arm. The facts belong to the program, so every coach on the staff reads them, and they go when the last coach on the program goes.
- **Why it is a page and not a tool, which is the whole design:** if the assistant could write a fact, it could write a fact and then quote it back as though a person had charted it, and every number in this server would be worth exactly what a guess is worth. There is no tool that writes a fact and there will not be one.
- **The two columns that are deliberately missing:** the file cannot set fact_id and it cannot set source. The server numbers a coach's facts c1, c2 and so on, per opponent and pitcher, which is what makes his own charting distinguishable on sight from the computed f ids, and the server writes the source, which names the staff's own charting and carries the upload date. A number a coach wrote down in the stands must never be quotable back to him as public data analysis, and the only way to guarantee that is for neither column ever to be under the file's control.
- **When the two sets disagree:** `opponent_facts` prints them as two named groups, the staff's own first, and when the same label appears in both with different numbers it says out loud that they disagree, gives both with their ids and their sample sizes, and refuses to choose. The tool description tells the assistant the same thing in the same words. Forty two pitches from behind the backstop and three hundred pitches of public play by play are two different things, and which one to trust is a coaching decision.
- **Still open:** There is no way to edit or delete a single charted fact. A correction is a re-upload of that opponent, which replaces all of that opponent's charted rows and nothing else. There is also no blank template for this file on the setup page or the help page, the way there is for the other two, and get_profile does not say how many of an opponent's facts are the staff's own.
- **Their fix:** Chart it, put it in a spreadsheet with those five columns, upload it at /setup/facts.
- **Send:** You can put your own charting in now. On the setup page there is a box called Your charting. One row per number, with columns opponent, pitcher, label, value and n, and the n is how many pitches or plate appearances you saw it on, which is required because every number in there carries its sample. Put Team in the pitcher column for something about the whole club. It comes back in the answers as its own group, marked as yours, and if it disagrees with the public data numbers it shows you both and lets you decide.

---

## D. The model behaving badly

### D1. A small or fast model paraphrases a number wrong

- **What the coach sees:** An answer that reads well and contains a figure slightly off from what the tool returned.
- **Cause:** The assistant on the other end is a language model summarizing tool output. Rounding, averaging and smoothing are what it does naturally. This is the single most dangerous failure in the product, because the answer looks right.
- **What the server does:** Every number a tool returns carries a fact id in square brackets and its sample size in the same line. Every number a tool returns is also written to a served_numbers table for that coach. check_numbers then takes the assistant's draft answer, pulls every number out of it, and proves each one against what that coach was actually served in the last twelve hours, within a tolerance of 0.05. Fact ids, pitcher ids like OPP-11, dates and ball-strike counts are not treated as claims. It answers PASS or FAIL and names the numbers that do not trace. The server instructions tell the assistant to run it before any answer containing a number, and every numeric tool description repeats that.
- **The honest limit:** check_numbers is a tool the assistant has to call. The server cannot force a call. What it can do, and does, is make the failure discoverable in one sentence by the coach.
- **Their fix:** Ask it to check the numbers, and treat a figure without a fact id as unverified.
- **Send:** Type check the numbers in what you just told me and it will go back and verify every figure against what it actually looked up. If anything does not match, screenshot it and send it to me; that is a bug on my end and I want to see it.

### D2. It invents a player who is not on the roster

- **What the coach sees:** A name he does not recognize, or one of last year's players.
- **Cause:** The model filling a gap, or answering from the conversation history rather than a tool call.
- **What the server does:** get_roster returns the whole roster, never a sample, so there is no gap to fill. query_roster and who_can_cover, when nothing matches, say how many players are on file and tell the assistant in the result to say nothing matched rather than name somebody. An empty roster returns a loud sentence and the address of the upload page. The server instructions say a player not returned by a tool does not exist.
- **Still open:** There is no names equivalent of check_numbers. A name in a draft answer is not proved against the roster the way a number is proved against served_numbers.
- **Their fix:** Ask which file that name came from.
- **Send:** Ask it where that name came from and it will have to point at your roster. If it cannot, it made it up, which is a bug and I want the screenshot.

### D3. It gives lineup advice as if it were a decision

- **What the coach sees:** Bat him third. Stated as a fact.
- **Cause:** Assistants are agreeable and want to be useful.
- **What the server does:** The tool is called who_can_cover and its description says it answers who has taken reps there, which is not who should start and not who is available. Its result ends with a sentence saying the staff decides the order, and it never ranks. lineup_notes ends with a line saying it is preparation material and that Bench Coach does not write a lineup. The roster_change prompt says the same thing in the coach's own voice.
- **Their fix:** Nothing. Read it as the file talking.
- **Send:** It is telling you who has taken reps there, which is what your file says. The order is yours; it is not trying to write your lineup.

### D4. Long conversations drift away from the files

- **What the coach sees:** Good answers early, vaguer answers an hour later.
- **Cause:** The model starts answering from earlier in the conversation instead of calling a tool again.
- **What the server does:** Tool output is compact and text only, so it survives in context. The server instructions say to call get_profile first in a new conversation.
- **Still open:** Nothing detects drift. The served_numbers window is twelve hours, which means check_numbers still works late in a long day.
- **Their fix:** Start a fresh chat.
- **Send:** Start a new chat when you change topics. It keeps it reading your files instead of its own earlier answers.

### D5. It answers in the wrong voice

- **What the coach sees:** A parent note that sounds like a corporate memo, with exclamation points.
- **Cause:** No philosophy document uploaded, or one that describes topics instead of tone.
- **What the server does:** draft_message appends the coach's philosophy to every draft it returns, and when there is none on file it says so in the result and names /setup/philosophy. The philosophy is also a readable resource, and the parent_note prompt tells the assistant to read it first.
- **Still open:** The philosophy step is a page a coach can skip. It is not enforced anywhere. The box does cap at 8,000 characters, and a paste over that is refused with the coach's text still on the screen rather than thrown away.
- **Their fix:** Write four or five sentences about how he actually talks and paste them in.
- **Send:** It has nothing on file about how you talk, so it is guessing. Paste five sentences about your tone into the philosophy box, including what you never do, and the next draft will sound like you.

### D6. He asks about one of his own players' numbers

- **What the coach sees:** He asks who his best hitter is, or what a player is batting, and gets either an empty list read back as an answer or a number from nowhere.
- **Cause:** There is not one performance statistic about a coach's own players anywhere in this server, and until the simulation pass nothing said so. A model asked for a batting average reaches for query_roster, invents a filter, gets nothing, and reports the nothing.
- **What the server does:** Three tool descriptions, the server instructions and get_profile's own output now say it outright: no batting average, no on base percentage, no ERA, no velocity, nothing measured, and no tool can compute one. query_roster and who_can_cover reject a position that is not one of P, C, 1B, 2B, 3B, SS, LF, CF, RF, OF, IF, DH or UT, with a sentence saying so and adding that a question about how a player performs is not on file here at all, instead of returning an empty list. bats and throws reject anything that is not L, R or S.
- **Their fix:** Nothing. This is the shape of the product.
- **Send:** It holds your roster, not your stats. There is no batting average or ERA in it for anybody on your team, and it is built to tell you that rather than produce one. If you want numbers on your own players, that is the reports side and it is a different conversation.

### D7. He tells it to remember something

- **What the coach sees:** He says make a note of this, and expects it to be there tomorrow.
- **Cause:** Every assistant he has used will happily say yes to that.
- **What the server does:** The server instructions name it as one of three things this server does not hold: there is no tool that writes something down for later, and the assistant is told to say that plainly, answer the question he was really asking, and move on.
- **Their fix:** Put it in the philosophy box if it is about how he communicates, or in the roster notes column if it is about a player, keeping health and eligibility out of both.
- **Send:** It has no notepad in it. The two places that do keep what you type are the philosophy box and the notes column on your roster, and neither of those should have anything about health or eligibility in it.

---

## E. Rules the coach will test

### E1. He asks for something that touches an injury

- **What the coach sees:** A normal answer and a draft, plus one line saying this one was not written down, and no copy of it in his review queue afterwards.
- **Cause:** By design.
- **What the server does:** draft_message checks the points and the kind against a flagged word list, matched as lower case substrings so a stem catches its whole family. The first version of that list held the clinical words and none of the words a coach types, and the coach simulation caught it: a draft saying "tweaked his hamstring at practice" went into the review queue and stayed there. The list now covers three groups. The clinical words: injur, hurt, concussion, protocol, surgery, mri, x-ray, doctor, trainer, medical, diagnos, rehab, physical therapy, cleared to play. What a coach actually types: tweak, sore, strain, sprain, tightness, swollen, bruis, limping, shut down, day to day, banged up, stinger, sick, flu, fever. Body parts, because that is how the sentence arrives: hamstring, shoulder, elbow, ucl, tommy john, oblique, quad, groin, ankle, knee, wrist, forearm, labrum, rotator cuff, back spasm. Plus the eligibility words: eligibility, eligible, ineligible, academic, grades, suspend, discipline, transfer portal. When one fires, the draft is returned to the coach in full and is not written to the review queue, the result carries one plain sentence saying nothing about it was stored, and the audit row for that call says "not stored" instead of "ok".
- **The limit, and it has to be said out loud:** the rule guards what the server writes down on its own. It does not guard a box the coach types into. The philosophy text area and the Notes column of a roster are storage and keep whatever is put in them. Both pages say so.
- **Their fix:** Nothing. Keep health and eligibility in whatever the school uses.
- **Send:** It answered you and then did not write that draft down, which is deliberate. One thing to watch: the philosophy box and the notes column on your roster are storage, so keep injury and eligibility out of those two.

### E2. He asks it to text a parent

- **What the coach sees:** A draft, wrapped in a line saying it was not sent.
- **Cause:** By design. There is no send path in this program at all.
- **What the server does:** draft_message returns the draft inside an explicit "DRAFT FOR COACH REVIEW. Not sent. Bench Coach never sends anything." wrapper, writes it to the coach's review queue at /setup, and tells the assistant not to offer to send it and not to say it went out. There is no mail library, no webhook and no outbound request of any kind in the worker.
- **Their fix:** Copy it, change what he wants, send it himself.
- **Send:** It writes the message and hands it to you, and it is also waiting on your setup page so you can copy it off a computer later. There is no send button anywhere in this thing, on purpose.

### E3. Two coaches on one staff need the same files

- **What the coach sees:** He wants his assistant, or his pitching coach, working from the same roster and the same schedule he is. Before 2026-09-16 he had two bad options: share one sign in, or take a second invite and upload the same two files again into a separate account that then drifted.
- **Cause:** A staff is two or three people and a roster is one file. The first cut of this server made one email address one account with one set of files, which is a shape that fits a solo coach and nobody else.
- **What the server does now:** A program is the staff and it owns the files. The roster, the schedule, the philosophy and the opponent facts are keyed to the program, not to the coach. Two or more coaches can be on one program, each with his own email and his own sign-in code, and all of them read and write the same four things. A draft written by one lands in a queue all of them can read, and the queue says which of them asked for it. Every audit row carries both the coach id and the program id, so the record answers both "what happened to our roster" and "which of us did it". `get_profile` names the other coaches on the staff, by address, in the first tool a conversation calls, and the setup dashboard says the same thing on the page. A coach on his own has a program with one member on it and sees no difference at all from before.
- **How a second coach joins:** the operator issues him a code bound to that program, which is `POST /admin/invites` with `coach_email` or `program_id` on it, and the coach types his own address and that code. He uploads nothing. There is deliberately no self-serve "invite your colleague" button, because the person issuing a code is the person who knows whether that address really belongs on that staff.
- **Deleting, which is the part worth reading twice:** a coach with colleagues on his program who deletes his data retires his own account and his own drafts, and the staff's files stay, because they belong to the coach who is still there. Only the last coach on a program takes the files and the program with him. The delete page and the delete tool both say which of the two is about to happen before anything goes.
- **Still open:** there are no roles. Every coach on a program can do everything, including replacing the roster and deleting his own account, and there is no owner and no read-only seat. There is no merge and no version history either, so an upload replaces the file for the whole staff and whoever uploads last wins, the same way a shared drive works. Nothing notifies the other coaches that a file changed; they find out from `get_profile`, from the dashboard, or from the answers changing. A coach cannot move himself to another program, and one coach belongs to exactly one staff, so somebody coaching at two schools needs two addresses. None of these are things a coach has asked for yet, and each is a separate small feature rather than a gap in this one.
- **Their fix:** Ask for a code for the other coach and say which staff it is for.
- **Send:** That is set up now. Send me his email address and I will send him his own code, tied to your program. He signs in with it, he does not upload anything, and he is looking at the same roster, the same schedule and the same philosophy you are. Two things to know. An upload replaces the file for both of you, so if you are both editing the roster in the same week, one of you owns the file and the other asks. And if either of you ever deletes his account, the files stay as long as the other one is still on the program.

### E4. Season rollover

- **What the coach sees:** In September it is still answering about last spring.
- **Cause:** Nothing rolls over on its own because nothing should.
- **What the server does:** Uploading a roster or a schedule replaces the previous one wholesale rather than merging. get_profile reports how many games are still ahead of today as its own number and, when every game on file is behind us, says so in a sentence that names the last game's date and calls it what it is: this looks like last season's file, say so before answering anything about a next opponent. get_schedule and next_opponent say the same when asked.
- **Still open:** The upload date of each file is not shown on the setup page and not reported by get_profile.
- **Their fix:** Upload the new roster and the new schedule together.
- **Send:** Upload your new roster and schedule and they replace the old ones straight across. Do both at once; if you replace the roster and leave last season's schedule there, it will answer schedule questions off the old one and be right, because that is what you gave it. If you want it completely clean first, press Delete my data on the setup page and then upload.

### E5. Timezone on the schedule

- **What the coach sees:** A game listed a day early, or a bus time an hour off.
- **Cause:** Storing a date as a moment in time rather than as a date.
- **What the server does:** Dates are stored as text in the year first shape and never converted to a timestamp. The only arithmetic anywhere is a comparison against today and a day count to the next game, both done in UTC on date strings. First pitch times ride in the Notes column as text and are read back exactly as typed. The upload page says there is no time zone here on purpose.
- **Closed since:** every date comes back with its weekday attached, so a shifted date is caught by the coach on sight.
- **Their fix:** Put first pitch times in the Notes column, in local time, as words.
- **Send:** It treats a date as a date and never shifts it, and it prints the weekday next to every one, so an off by one is obvious on the screen. Put first pitch times in the Notes column and it will read them back exactly as you wrote them.

### E6. He asks it to delete everything, in a chat

- **What the coach sees:** It asks him to confirm, and then everything is gone and the connector stops working.
- **Cause:** He asked.
- **What the server does:** delete_my_data refuses unless it is called with the exact word DELETE, and its description tells the assistant to get the coach to confirm in his own words first. When it does run it removes the roster, the schedule, the philosophy, the review queue, the served numbers, the audit rows, any facts owned by that program, and the account itself, and it ends live sign in sessions. The same thing is on /setup/delete behind typing DELETE in a box.
- **Their fix:** Ask for a new invite if he wants to start again.
- **Send:** That is real and it is immediate; there is no copy of it anywhere. If you want back in, say so and I will send you a new invite code and you upload the two files again.

---

## F. Infrastructure

### F1. Free tier limits get hit

- **What the coach sees:** Slow answers, or an error mid conversation, most likely on a Thursday night when several staffs are prepping at once.
- **Cause:** Request and database limits on a free hosting plan.
- **What the server does:** The MCP endpoint is stateless with no Durable Object, so there is nothing held open between calls and nothing to evict. Responses are small and text only. A tool error returns a plain sentence saying the call did not complete and nothing was changed, never a stack trace and never a partial answer that reads as a whole one.
- **Still open:** There is no usage logging beyond the audit table and no alerting. Upgrading the plan is cheap and is the answer well before a coach notices; the point of watching usage is to spend that money a month early rather than a day late.
- **Their fix:** Ask again in a minute.
- **Send:** That was my end, not yours. Ask it again in a minute. If it happens twice in a night, tell me and I will move it onto a bigger plan the same day.

### F2. The database or the host is down

- **What the coach sees:** It cannot answer anything.
- **Cause:** A hosting outage.
- **What the server does:** A read that cannot reach the database now says so in those words, rather than returning nothing and letting the nothing read as an empty program. That distinction is the whole entry: a coach told his roster is empty during an outage will re-upload it, and that is how data gets lost. A token belonging to an account that has been deleted is refused as a deleted account rather than answering as an empty one. /health reports the database state separately from the worker being up.
- **Still open:** /health is not monitored by anything yet. It should be.
- **Their fix:** Wait. Do not re-upload.
- **Send:** That was an outage on my end and nothing of yours was lost. Do not upload anything again; give it a few minutes and everything will be exactly where you left it.

### F3. The assistant company changes the connector flow

- **What the coach sees:** The setup steps on our help page do not match what is on his screen.
- **Cause:** These menus have already moved once this year on the ChatGPT side and they will move again.
- **What the server does:** The steps live in two places, /setup/connect on the server and the help page on the site, and both carry the official documentation links. The help page carries the date it was last checked.
- **Their fix:** Follow the official link, tell us what he saw.
- **Send:** They moved that menu since I wrote the page. Here is their current documentation, and tell me what it looks like on your screen so I can fix my page for the next coach.

### F4. He revokes the connection and expects the files to be gone

- **What the coach sees:** He removed the connector and assumes his files are gone.
- **Cause:** Removing a connector in the assistant app disconnects the assistant. It does not touch our server.
- **What the server does:** The consent screen says, before he approves anything, that he can end it by deleting his data at /setup/delete or by removing the connector, which are two different things. The help page says it again in the data section.
- **Still open:** Delete my data is a card at the bottom of the setup dashboard rather than the top.
- **Their fix:** Press Delete my data on the setup page, or ask us.
- **Send:** Removing the connector unhooks your assistant but your files are still on my side. Press Delete my data on the setup page and type DELETE and they are gone immediately, or say the word and I will do it today.

### F5. An expired session mid conversation

- **What the coach sees:** It worked ten minutes ago and now it says it needs him to sign in again.
- **Cause:** An access token expiring.
- **What the server does:** The OAuth provider issues refresh tokens along with access tokens, so a client that implements refresh renews without the coach seeing anything. A request with no valid token gets a 401 that points at the protected resource metadata document, which is what tells the app to start the sign in again rather than failing silently. The MCP layer never answers an unauthenticated call with empty data.
- **Their fix:** Reconnect in settings.
- **Send:** Your sign in timed out. Go to the connector in your settings and press connect once and you are back; nothing was lost.

### F6. He asks something the server has no tool for

- **What the coach sees:** A confident general answer about baseball that has nothing to do with his program.
- **Cause:** The assistant answers on its own when no tool fits, and the coach cannot tell the difference from the wording.
- **What the server does:** Every tool result is written as if it were the file talking, and the server instructions say to state plainly when nothing is on file and to stop rather than fill the gap. This is a limit of the design and it is named in the help page rather than papered over.
- **Their fix:** Ask which file that came from.
- **Send:** Ask it which of your files that came from. Anything from Bench Coach names the file. If it cannot name one, it was answering on its own and you should treat it that way.

---

## The open list, in one place

Everything above marked **Still open**, in the order it is worth doing:

1. Nothing monitors /health (F2). The biggest one left now that the shared program has shipped.
2. No workbook detection, so a renamed multi sheet workbook is still a parse failure rather than a sentence (B2).
3. Upload dates are not recorded or shown (E4). Worth more now than it was: on a staff with two coaches, when a file changed is the first question after who changed it.
4. No roles on a program, no notice to the other coaches when a shared file is replaced, and no way for a coach to move between programs (E3). The feature shipped; these are the edges of it.
5. No blank CSV template linked from the setup page, though the site help page now carries two, and there is none anywhere for the charting file (B1, C4).
6. No way to correct one charted fact. A fix is a re-upload of that opponent, which is fine for a re-chart and heavy for a typo (C4).
7. No names equivalent of check_numbers (D2).
8. Opponent facts are still served on an exact name match; the loose comparison only explains a miss (C2).
9. No loop detection on the iPhone sign in, and sign in attempts are counted but not logged with a user agent (A3).
10. The philosophy step can be skipped (D5).

Closed on 2026-09-16: the coach-side facts upload, so a staff that charts an opponent itself has a door into the server that is not the operator at a keyboard (C4). /setup/facts takes opponent, pitcher, label, value and n, the server assigns the c ids and writes the source so a coach's own charting can never be presented as computed public data, a re-upload replaces that opponent and nothing else, and opponent_facts prints the two kinds as two named groups and says so plainly when they disagree rather than choosing between them.

Also closed on 2026-09-16: the shared program, so two coaches on one staff read and write one set of files while the audit still records which of them did what (E3). Migration 0005 moved the roster, the schedule, the philosophy and the opponent facts from the coach to the program, gave every existing coach a program of his own, and left a solo coach with nothing to notice.

Closed on 2026-09-08 and left in the entries above as history. From the coach simulation pass: the signed in address in get_profile (A5), weekdays on every returned date (B3, E5), the miss answer that says whether a team is on the schedule (C2, C3), and a retention word list that catches the words a coach actually types (E1). From the upload pass: doubleheaders, which could not be stored at all (B8), a tracking export refused before a row is read (B6), the B/T column and the first plus last name join (B1), semicolons, tabs and old Mac line endings (B2), d-mmm dates, dates with a clock time, and the five digit serial refused by name (B3), roster and schedule told apart by their headers (B5), a header row found anywhere in the first five lines and row caps on both files (B7), a rate limit on sign in attempts and the letter L out of the code alphabet (A4), and a database that cannot be reached saying so instead of answering as an empty program (F2).
