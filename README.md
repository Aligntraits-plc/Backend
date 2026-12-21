# AlignTraits backend fix (21 Dec 2026, late): Automate runs that made no drafts

Four files in src/services/automation: claude.ts, features.ts, service.ts, store.ts. Copy them over the same files and redeploy on Railway. This includes last night's search fix (the "Country code NG" error), so you can skip that zip. Deploy after every other zip of 20 and 21 Dec. The table change (two new columns on automation_runs) happens by itself on first use.

## What was wrong
- After a web search, Claude often writes what it found as sentences, or says what it will look for before searching. The code only read JSON, so those answers were thrown away without a trace. That is the most likely reason the course data check, key dates, news and scholarships made no drafts.
- Search requests had too little room to answer (1,500 tokens), so a long answer could be cut off halfway.
- Ally in the channels skipped every channel on Run now, because the weekly digest had just posted there as Ally (one Ally post a day per channel).
- Nothing recorded why a run made no drafts.

## The fix
1. Only Claude's text after the last search result is read as the answer.
2. Search requests get room for 4,000 tokens.
3. When an answer has no readable JSON, one extra request without search turns it into the shape. It may only use facts, links and quotes from the answer. That costs a fraction of a cent.
4. Every run now records what Claude returned, how many were kept and why the rest were left out. For example: "Claude returned 3 items, 1 kept. Left out: date already passed (1), link not on an official exam site (1)". Other examples are "Quiet hours", "No question in the public channels has gone 2 days without an answer" and "Claude ran out of room to answer".
5. Each run writes one line to the server log, starting with [automate]. When a run asked Claude and got nothing usable, the start of Claude's answer is logged too. On Railway: your backend service, Deployments, View logs, then search "[automate]".
6. Ally in the channels: Run now drafts for every channel while Auto approve is off, because nothing posts until you approve it. With Auto approve on, it still keeps to one Ally post a day per channel.

The admin API now sends this note with each feature's last run. Showing it on the Automate page is a small design change, waiting for approval.

## Prompts
automate-prompts-2026-12-21.md in this zip lists every prompt and the checks each draft must pass. It is for reading only, not for the repo.

## Checks
Typecheck: no new errors. Automate tests 65 of 65, including a real-shaped web search answer written in sentences. Ally in team messages 23 of 23.
