# LeetCoach — MVP

A Chrome extension that acts as a coding coach on LeetCode: hints, code review,
and complexity feedback instead of instant full solutions. Contest pages are
locked to hint-only mode, enforced on the backend so it can't be bypassed.

## Structure
```
extension/     Chrome extension (Manifest V3)
backend/       Express server that holds the API key and enforces coaching rules
```

## Run the backend
```bash
cd backend
npm install
export GEMINI_API_KEY=AIza-your-key-here   # free at aistudio.google.com, no card
npm start
# → LeetCoach backend listening on :8787
```

Get the key: go to **aistudio.google.com**, sign in, click **Get API key → Create API key**. No billing required for the free tier.

Free tier limits to know (Google adjusts these occasionally — check AI Studio for current numbers): roughly 15 requests/minute and 1,000–1,500 requests/day on the Flash-Lite model this backend uses for hints/reviews. That's plenty for personal use and testing with a handful of friends; if you hit a 429, the backend now returns a friendly "try again in a few seconds" message instead of crashing.

## Load the extension
1. Open `chrome://extensions`
2. Toggle **Developer mode** (top right)
3. Click **Load unpacked** → select the `extension/` folder
4. Open any `leetcode.com/problems/...` page
5. Click the compass icon bottom-right to open the coach panel

## What's wired up
- Scrapes problem title/description and your current editor code
- **Get a hint** — 3-level Socratic ladder (nudge → approach → pseudocode), never full code
- **Review my code** — flags the single biggest issue, states current complexity
- **Check complexity** — plain-language Big-O read on your code
- **Show full solution** — disabled automatically on `/contest/*` URLs, and the backend refuses it too even if that check is bypassed client-side
- Local credit counter (10 to start, spends 1–3 per action) — placeholder until real accounts exist

## Staying inside the free tier
- **Model tiering**: hints/reviews/complexity/free-text use `gemini-2.5-flash-lite` (highest free-tier request quota); only "Show full solution" uses `gemini-2.5-flash` for slightly better reasoning — still free.
- **Response cache** (in-memory `Map`, keyed by problem + mode + hint level) skips the API call entirely for repeat requests — this is what actually protects your daily quota, since free-tier limits are request-count based, not token-based. Swap for Redis once you have real traffic, since this resets on server restart.
- **Capped `maxOutputTokens` per mode** keeps responses short and avoids wasting quota on verbose output.
- If you outgrow the free tier (many concurrent users, need higher RPM), Gemini's paid tier is still far cheaper than most alternatives — or move just the "solve" mode to a paid model and keep hints/reviews on the free tier indefinitely.

## Not built yet (see the report for the roadmap)
- User accounts / server-side credit ledger
- Awarding credits for unassisted solves (hook exists in `background.js`, needs a submit-success listener)
- Response caching is in-memory only — swap for Redis before shipping
- Chrome Web Store packaging, privacy policy page, screenshots
