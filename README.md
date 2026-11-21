# Backend hotfix, 21 November 2026

Why the backend crashed: the 18 November package update moved the Supabase library to a version that only runs on Node 22. Railway builds the backend on Node 18, so the server stopped at start up with "native WebSocket not found". The app no longer uses Supabase, but old keep-alive code still connected to it at start up.

What this fixes: the unused Supabase code and package are removed. Everything from the 18 November update stays (sign in lock, "Incorrect email or password", package updates).

## Files in this zip (backend only)

- package.json (Supabase package removed)
- package-lock.json (Supabase package removed)
- src/lib/preventDisabledServices.ts (Supabase connection and twice weekly ping removed; the 14 minute self ping stays)

## How to deploy

1. Copy these files over the same paths in the backend repository, keeping the folders.
2. Commit and push. Railway rebuilds the backend.
3. Check https://api.aligntraits.com/api/v1/ shows the AlignTraits API welcome message.
4. Optional, after it is up: delete SUPABASE_URL and SUPABASE_KEY from the Railway variables. Nothing reads them now.

No frontend changes are needed.

Tested on Node 18.20.8 against a test database: the server starts, the API answers, a wrong password gets "Incorrect email or password", a correct password signs in, and the course list loads.
