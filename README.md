# AlignTraits backend update (21 Dec 2026, evening): Ally in team messages

Deploy order: copy this zip after every other zip of 20 and 21 Dec (backend 20 Dec, backend plans, backend automate, terms and payments). Files here are the newest copies, so they replace the ones from the automate zip. Then deploy the matching frontend zip. A new table (team_thread_flags) is created by itself on first use. There's nothing to run by hand.

## What it does
When a student messages the AlignTraits team in Community, Ally (the AI assistant) can reply first.

- Ally answers only questions about using AlignTraits (plans and prices, paying by card or bank transfer, school codes, practice exams, results, guardians, Community, the support email), and only from facts written into the code. It never makes up an answer.
- Ally hands these to a person and does not try to answer: payments that went wrong, refunds, account problems, complaints, worries or wellbeing, safety, and anything it is not sure of. The student sees a short message that a person will reply, and every admin and super admin gets an email with a link straight to the conversation.
- Urgent words (for example about self harm or abuse) are always flagged as urgent and emailed to admins, even when Automate is off. Claude is not asked in that case.
- Ally only replies between 7:00 a.m. and 9:00 p.m. Lagos time, and stays quiet when a team member has replied in the last 2 hours or the conversation is already with the team. When a team member replies, the conversation goes back to Ally for next time.
- Students can tap "I want a person" at any time.
- Every Ally reply is listed under Admin, Website, Review queue, Auto approved for 30 days, where it can be undone (the message is removed).

It is the feature "Ally in team messages" in Admin, Website, Automate. It follows the main Automate switch and its own switch. It has no "Run now" because it runs when a student sends a message. Cost: about $0.0005 per reply.

## Files
- src/services/automation/allyTeam.ts (new): the replies, the handover, the urgent check and the thread tags.
- src/services/automation/features.ts, service.ts, store.ts: the new feature, with answered and handed over counts.
- src/services/communityService.ts, src/controllers/communityController.ts, src/routes/communityRoutes.ts: Ally replies after a student's message, and the new route POST /community/team/person.
- src/services/communityAdminService.ts: tags in the team inbox (needs the team, urgent, Ally answered), urgent first, and a team reply clears the tag.

## Checks
Typecheck: no new errors. Tests: Ally in team messages 23 of 23, Automate 58 of 58.
