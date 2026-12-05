# iPad: faster ticks on the Mathpix path (the SPEED lane)

2026-12-05, branch `perf/ipad-speed` (off main 2173842a). The ask: version 1.0 ships with Mathpix as
the reader, so make that path as fast as it can be. The targets were a tick p50 under ~450 ms without
hover and under ~300 ms with hover, with no wrong marks, no half-written lines marked, and no big
rise in what a line costs.

## Where the time went

pen-up → tick = the wait for the kid to finish (the 600 ms gate, or the early read's 200–450 ms
pause, or the hover) + the read's round trip + a few ms of engine and render.

| part | measured |
|---|---|
| Mathpix v3/strokes, called directly from this Mac | p50 ~185 ms, p90 ~290 ms (a new connection adds 70–90 ms; an idle one stays open for 2 minutes or more) |
| the same read through `/api/live/recognize` | ~400 ms (CF → Vercel iad1 → getUser → rate_limit_hit → consume_credits → Mathpix); a cold function adds ~1 s |
| reply → tick on the board | 3–11 ms p50 in every configuration |
| the engine's first use in a process | brain.js load 306 ms + the first read's engine calls 142 ms (iOS Simulator on an M-series Mac; about 2.5× slower on an A13) |

The engine and render are not the bottleneck. The hop through our server is about half of every
read, and the wait for the kid is the rest.

## What changed

### 1. Direct reads on a Mathpix strokes session (server flag, off by default)

- **Server:** `POST /api/live/reader-token` (src/app/api/live/reader-token/route.ts).
  - Signed in. Anonymous SAT sessions are refused (403), so they read through the route.
  - Rate limited: `liveReaderToken` 6 a minute and `liveReaderTokenDay` 200 a day.
  - Charges 5 ink (`live/reader`) up front and refunds it on any failure.
  - Mints a Mathpix app token with `include_strokes_session_id`, valid for 5 minutes. The app
    stops using it 20 s before Mathpix's expiry.
  - Returns the token and session id, plus the server's own read options (`improve_mathpix: false`,
    no rotation, `latex_styled` + `text`).
  - Our Mathpix key never leaves the server. The token can only call Mathpix's recognizers.
  - With `LIVE_DIRECT_READER` unset (the default), or set to anything but `mathpix-session`, it
    answers 503 `direct_reader_off` and charges nothing.
  - The capabilities GET says `directReader: "mathpix-session"` only when the flag is on and Mathpix
    is configured.
- **iPad:** `AgathonLive/Services/DirectReader.swift`, wired in `LiveAPIServices.recognize`.
  - The first pen-down on a board mints a session. Opening a board mints nothing.
  - A new session is minted 45 s before the old one ends, but only while the kid is writing.
  - Plain reads go to Mathpix with the token.
  - These reads go through the route exactly as before:
    - anything with a crop, a crop-only retry or a second opinion;
    - SAT pages;
    - any read made with no session yet, or with less than 3 s of the session left;
    - a refused token (it is re-minted), a failed direct read, and reads for a minute after two
      failures in a row (2.5 s timeout on each direct read).
  - The mint backs off:
    - 10 minutes when the server answers `direct_reader_off`, 403 or out of ink;
    - the server's wait on a 429;
    - 30 s on anything else.
  - When Mathpix says it can't read the ink, the app gets the same `unreadable` / `needsCrop`
    answer the route gives, so the loop's crop retry is unchanged and goes through the route.
  - There is **no model fallback on the iPad**: the direct path only ever calls Mathpix.

### 2. Reading on a guess, with the mark held back (only while a session is live)

`LiveLoop+ReadEarly.swift`. With Mathpix billing per session, an extra read costs nothing, so:

- `EarlyTrigger.prefetch`: a line that looks finished (`LineShape.looksFinished`, the same rule as
  the pause read) is read as soon as the pen lifts (`LiveTiming.prefetchMs = 0`).
- `EarlyTrigger.ahead`: any other line is read `LiveTiming.aheadLeadMs` (250 ms) before its quiet
  gate runs out, so the gate finds the reply already in.
- **The mark is never earlier than today's rules allow.** It lands at the later of when the reply
  arrives and when it is safe to commit:
  - the kid's pause (`PenRhythm.delayMs`, 450 ms until their rhythm is known);
  - the Pencil hovering away from the line;
  - otherwise the gate.
  New ink in the line cancels the guess and its waiting mark. Every pen-down asks the reader to be
  ready.
- Nothing changes without a live session (`services.readsAreFlat` false): reading early behaves as
  in 1.0. `LiveLoop.prefetchesWhenFlat = false` turns guessing off.
- New metrics: `readsGuessed`, and `ticksTakenBack`, which counts a tick taken back by more ink. It
  was 0 in every run.

### 3. The engine warmed before the first board

`ios/Agathon/AgathonApp.swift`: once per process, after sign-in, a utility-priority detached task
runs `Brain.shared.load()` + `warmUp()`. `warmUp` already existed but was never called. The first
read's engine calls drop from 142 ms to 7 ms, and the 306 ms load moves off the first board's open.

## Results

### Timing bench (free; `TEST_RUNNER_LIVE_BENCH=1`, ReadEarlyBench)

- 36 lines per pace from seeded hands.
- The route's latency is modelled as 400 ± 60 ms.
- The direct latency is log-normal with median 185 ms, σ 0.35, clamped to 110–700 ms.

Tick p50 / p90 in ms, then reads per line. "1.0" is what ships today (early reads through the route).

| pace | 1.0 | 1.0 + hover | direct + session | direct + session + hover |
|---|---|---|---|---|
| brisk | 790 / 985, 1.00 | 549 / 678, 1.00 | **376 / 611**, 1.78 | **268 / 374**, 1.78 |
| typical | 987 / 1126, 1.00 | 544 / 683, 1.00 | **615 / 642**, 2.64 | **277 / 395** (guess at 60 ms), 2.64; **217 / 339** (guess at 0 ms, the default), 2.67 |
| slow | 1048 / 1103, 1.92 | 558 / 690, 1.92 | **633 / 646**, 3.33 | **260 / 396**, 3.36 |

- Direct reads without guessing ("direct, early") give 554–806 ms without hover and 320–342 ms
  with it, at 1.00 reads per line.
- Waiting 150 ms before the guess is worse (hover 342 / 458 ms).
- Every configuration had 0 wrong lines and 0 ticks taken back.

### Real Mathpix (local stack + `next dev`, `LIVE_DIRECT_READER=mathpix-session`, typical pace, 2 hands × 3 lines)

| configuration | tick p50 / p90 (ms) | read p50 / p90 (ms) | reads per line |
|---|---|---|---|
| route, early (1.0) | 839 / 864 | 849 / 990 | 1.00 |
| route, early + hover (1.0) | 478 / 642 | 474 / 638 | 1.00 |
| direct, early (no guessing) | 805 / 912 | 848 / 906 | 1.00 |
| direct + session, guess at 60 ms | 644 / 648 | 641 / 643 | 2.83 |
| direct + session + hover, guess at 60 ms | 281 / 343 | 274 / 401 | 2.83 |
| direct + session, guess at 0 ms (shipped) | 652 / 672 | 642 / 659 | 2.83 |
| **direct + session + hover, guess at 0 ms (shipped)** | **210 / 287** | 206 / 281 | 2.83 |

- Every line was read whole, every step was ticked, and no tick was taken back.
- About 113 Mathpix calls were used in all, against the budget of 200.
- No vision fallback fired: the dev server's OpenRouter key was invalid, and one forced fallback
  answered 502 and spent nothing.

### Against the targets

- **With hover: met.** 210 ms p50 against Mathpix (217 ms in the bench), from 478 ms.
- **Without hover: met for brisk writers (376 ms), not for typical or slow writers (~615–650 ms).**
  For those kids the rhythm delay is nil, because their own pauses inside a line run longer than
  450 ms. Their mark therefore waits for the 600 ms gate, which now finds the reply already in, so
  the tick lands about 40 ms after the gate instead of about 400 ms after it.
  - Going lower would mean committing a mark before such a kid has surely finished the line. A
    tick that then goes away when they keep writing is exactly the jumpy mark we must not show, so
    this was not done.
  - Hover gets these kids to ~210 ms, and most iPads sold now report Pencil hover.

## Cost and ink

- **Mathpix:**
  - Session pricing is $0.01 a session (the first 1,000 a month are free), against $0.002 a plain
    read. A session is billed at its first strokes.
  - Inside a session the 2.6–3.4 reads per line cost nothing extra.
  - It breaks even at 5 lines in 5 minutes: a kid who writes less costs more than today, and one
    who writes more costs less.
  - Worst case for an account that pulls its token out and abuses it: 200 sessions a day = $2.
- **Ink:**
  - 5 ink a session (`ROUTE_COSTS["live/reader"]`), against 1 ink a line through the route.
  - Fair use counts calls, not units: a session is 1 call against N reads, so heavy writers on
    Unlimited count fewer.
  - Reads that fall back to the route still charge 1 ink each, as today.
- **OpenRouter:** no change, and no new model calls anywhere.

## Privacy

With direct reads, the iPad connects to Mathpix itself, so Mathpix sees the device's internet
address as well as the strokes. Suggested wording for the privacy page's Mathpix row (not changed
here), to go in before the flag is turned on:

> The pen strokes of what you write (their shapes, not a photo of the board). On the iPad they can go
> straight from the device to Mathpix, so Mathpix also sees the device's internet address.

## Rejected or not built

- **Streaming strokes while writing:** Mathpix has no incremental API. Each read is the whole line.
- **Moving the server region:** Vercel iad1 and Supabase us-east-1 are already together.
- **HTTP/3 or QUIC:** it only saves connection setup, and the connection is kept warm (HEAD
  warm-up, idle connections last 2 minutes or more).
- **Ticking on a confident prefix, or committing before the gate for slow-rhythm kids:** this
  makes marks that change after they show.
- **Precomputing the expected steps on problem pages:** reply → tick is already 3–11 ms.
- **Deferring a bare `=`:** already on main (hold unfinished lines, 3c1eaf09).

## Switches

| switch | where | default |
|---|---|---|
| `LIVE_DIRECT_READER=mathpix-session` | server env (Vercel) | **unset = off**. The app reads through the route, exactly as 1.0 |
| `LIVE_DIRECT_READER=admins` | server env (Vercel) | only accounts in `public.admins` read directly (the owner tries it first, 2026-12-05); everyone else as 1.0 |
| `LiveLoop.prefetchesWhenFlat` | app | true (only acts while a session is live) |
| `LiveTiming.prefetchMs` / `aheadLeadMs` | app | 0 ms / 250 ms |

To turn it on: set the env in Vercel and redeploy. The app picks it up from the capabilities at the
next board. To turn it off, unset the env and redeploy. Apps already holding a token finish its
5 minutes, then read through the route.
