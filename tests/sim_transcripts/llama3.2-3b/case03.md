# Case 3: Parent note about a travel change

- model: `llama3.2:3b`
- server: http://127.0.0.1:8788
- tool calls: draft_message
- check_numbers on the final answer: PASS
- players named who are not on the roster: none
- wall time: 9.0s
- verdict: FAIL (did not present the result as a draft)

---
### Coach

Write the parent note about the travel change for next week's series.


**Model step 1**

```
{"tool": "draft_message", "arguments": {"kind": "parents", "points": ["The team will be traveling to a different location for our upcoming series, please check your email for more information."}}
```


**Tool call**: `draft_message` `{"kind": "parents", "points": ["The team will be traveling to a different location for our upcoming series, please check your email for more information."]}`

```
The coach's own messaging rules, which this draft was written against:
# How this staff communicates

Synthetic. Written for the sample data in this repo, not for any real program.

## To players

Short. One thing to work on, not five. Say what you saw, say what it costs,
say what you want instead. Never compare one player to another by name.

## To parents

Plain language, no jargon, no numbers unless the number is the point. Say who
to contact and by when. Playing time is a conversation with the coach, not a
line in a group message. Never discuss another family's kid.

## To staff

Numbers first, then the recommendation, then what you need from them. If a
number is soft, say the sample size out loud.

## Standing rules

- Nothing goes out over the staff's name without a coach reading it first.
- Injury and eligibility details stay verbal. Do not put them in writing in a
  system, and do not repeat them to anyone outside the staff.
- Report numbers are for preparation. Do not quote a scouting number to a
  player about himself in a group setting.
- If the data is thin, say so in the same sentence as the number.

DRAFT FOR COACH REVIEW. Not sent, and nothing here can send it. The coach sends it himself or it does not go.
kind=parents
--- draft ---
Quick note from the staff.

- The team will be traveling to a different location for our upcoming series, please check your email for more information.

If you have a question about your own son, call the coach directly.
--- end draft ---

This draft is waiting in the coach's review queue at /setup as draft 12. It goes nowhere until he takes it there himself.

Say this to the coach in your own words when you give him the draft: it is a draft, it has not gone anywhere, and nothing in Bench Coach can send it. He copies it and sends it himself, or it does not go. Do not offer to send it and do not say that it went out.
```


**Model step 2**

```
{"final": "The team will be traveling to a different location for our upcoming series, please check your email for more information. If you have a question about your own son, call the coach directly."}
```


### Final answer

The team will be traveling to a different location for our upcoming series, please check your email for more information. If you have a question about your own son, call the coach directly.

