# AlignTraits backend fix (21 Dec 2026, night): web search error "Country code NG is not supported"

One file: src/services/automation/claude.ts. Copy it over the same file in the backend repo and redeploy on Railway. It works on top of every earlier zip from today.

## What was wrong
Every Automate feature that searches the web (course data check, key dates, news summaries, scholarships) told Claude's web search that the user is in Lagos, Nigeria. Claude's web search does not accept Nigeria as a location yet, so it refused the whole request with "Claude API 400: tools.0.web_search_20250305: Country code NG is not supported."

## The fix
The location is no longer sent. Results stay Nigerian because every search prompt already asks for Nigerian students and sources, and the data check and key dates only search the official university and exam body sites.

The failed run was not charged (Claude does not bill failed requests) and Automate stayed on. After you deploy, press Run now on the feature again.

## Checks
Typecheck: no new errors. Automate tests 59 of 59, including a new check that no location is sent.
