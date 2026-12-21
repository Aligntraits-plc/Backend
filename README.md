# AlignTraits backend update (21 Dec 2026): Automate with Claude, Ally, demo videos in emails

Deploy order: the two backend zips of 20 Dec first (if not live yet), then this one, then the frontend zip of 21 Dec. Files that appear in more than one zip are newer here, so copy this zip last. New tables are created automatically on first use. There's nothing to run by hand.

## Before you turn Automate on
1. In the Claude Console (platform.claude.com), create an API key and buy credit. In the organisation's settings, allow web search.
2. In Railway, add the variable `ANTHROPIC_API_KEY` with that key. Never paste the key in a chat or in code.
3. Optional Railway variables:
   - `AUTOMATE_SCHOOLS_PER_RUN` (default 20): how many universities the data check reads each week.
   - `PARENT_WEEKLY_MAX` (default 500): the most parent emails sent each Sunday.
   - `API_URL` (for example `https://your-api.up.railway.app/api/v1`): used for the "Stop these emails" link. If it is not set, the link uses the website address plus /api/v1.
4. In Admin, Website, Automate: tap "I added credit" with the amount, check the budget ($20 a month to start), then switch Automate on.

Automate starts off. Until it is switched on, nothing calls Claude. Every feature starts switched on except the practice question check, and Auto approve starts off for all of them.

## What's in it

1. **Automate settings, credit and budget** (src/services/automation/store.ts, claude.ts, service.ts)
   - One main switch, a monthly budget and a switch plus Auto approve for each feature.
   - Model: Claude Haiku 5.5. Spend is counted from Claude's own usage figures, so it is exact. Credit left is an estimate: the credit you said you added, minus spend since then.
   - When the budget is used up, or Claude answers that the credit has run out, Automate switches itself off, every feature goes back to default mode, and every admin gets an email.

2. **The nine features** (src/services/automation/features.ts). Times are West Africa Time.
   - Course and school data check, Monday 3:00 a.m.: reads each university's own site for tuition, acceptance fee and cut off mark changes. A change is only kept when the page is on that university's site (or jamb.gov.ng) and has a quote.
   - Key dates, Monday 4:00 a.m.: JAMB, WAEC, NECO and other official sites only. Future dates only.
   - News summaries, Monday 7:00 a.m.: up to 3 stories found on the web (education, admissions, careers, student life, technology) plus new stories from your news sources. Each summary is 2 paragraphs.
   - Weekly digest from Ally, Monday 8:00 a.m.: posts in each public channel. With Automate off it still posts a plain list.
   - Unanswered questions, daily 6:00 p.m.: drafts a reply to a question nobody answered in 2 days.
   - Scholarships, Wednesday 3:00 a.m.: new scholarships with an official https link.
   - Ally in the channels, daily 12:30 p.m.: an ice breaker, light joke or kind word, at most once a day per channel, never between 9:00 p.m. and 7:00 a.m.
   - Parent weekly email, Sunday 6:00 p.m.: coming dates and followed scholarships for each parent or guardian, a button to the child's report, the parent demo, and a "Stop these emails" link. With Automate off it sends the same dates in a plain email.
   - Practice question check, Friday 3:00 a.m.: questions fewer than 35% of students get right, with a clearer explanation.

3. **Review queue** (src/services/automation/service.ts, src/routes/automationRoutes.ts)
   - Drafts wait for review unless Auto approve is on for that feature. Admins can edit allowed fields first, approve, reject, or undo anything that went live within 30 days. Drafts waiting more than 14 days are removed.

4. **Ally** (src/services/automation/ally.ts, src/services/communityService.ts, src/services/superAdminServices.ts)
   - A fixed account that can never sign in. Its Community posts show as "Ally" with the AlignTraits logo and an "AI assistant" tag. It is left out of the admin student list.

5. **Demo videos in emails** (src/services/demoVideos.ts, src/services/rolesMail.ts, src/services/mailServices.ts, src/services/inviteService.ts, src/services/ambassadorService.ts, src/views/email/*.ejs)
   - The sign up code and welcome emails carry the student demo. Counsellor, university and ambassador invites, and "You are now an ambassador", carry their own demo. The parent weekly email carries the parent demo.
   - Each "Watch demo" button opens that role's video file directly, for example https://www.aligntraits.com/assets/nwexgfr5tj.mp4. The files are in the frontend zip.

6. **Sender address fixed** (src/services/careerPathService.ts, src/services/monthlyPaymentService.ts, src/services/mailServices.ts)
   - 5 emails were sent from no-reply@aligntrait.com (missing s). They now use no-reply@aligntraits.com like every other email. Check that aligntraits.com shows as verified in Resend.

## Checked
- 58 new checks pass against a real Postgres database: settings, cost per call, every feature, official site and date checks, duplicates, approve, edit, reject, undo, auto approve, unsubscribe, out of credit, budget stop, default mode, old drafts.
- Earlier checks still pass: 20 Dec 33, plans 16, practice exams 68, course page 37, sign in 11.
- Type check: no new errors.
- Not tested against the real Claude API, Railway or real emails.

## Deploy
Copy the files to the same paths, commit and push. Railway redeploys.
