# The on-device reader (MyScript iink)

MyScript's on-device Math recognizer can be the iPad's first reader of a kid's handwritten maths. It reads each line while the kid writes, so the LaTeX is ready when the pen lifts. Mathpix (`POST /api/live/recognize`) stays as the fallback and the confirmation. All of it sits behind a server switch: with `LIVE_ONDEVICE_READER` unset, nothing changes, and no engine is ever started (so there is no licence check). Nothing of MyScript but the SDK is in the app: the licence comes from the server and the recognition assets are an On-Demand Resources download, so the reader is turned on the day the contract is signed, with no app update.

## Modes

| mode | what happens |
| --- | --- |
| `off` (default) | Mathpix reads every line, as before. No recognizer is ever created. |
| `shadow` | Mathpix decides. The on-device reader reads the same lines alongside it. Agreement is counted (`LiveLoop.onDeviceStats`), and the kid sees nothing of it. |
| `first` | A sure on-device read is the line's reading: no call, no wait. An unsure read goes to Mathpix. If the two disagree, the line is asked about ("I read…" / "?"), never ringed. If Mathpix has nothing, the unsure read is kept in doubt (asked about, never ringed). |

"Sure" (`OnDeviceAgreement.sure`) means plain K–8 maths only (no integrals, sums, arrays or stray symbols), the reader's own confidence ≥ 0.9 when it gives one, and a line the engine can read (a bare answer, or an equation or expression; not unknown or text). "Agree" (`OnDeviceAgreement.agree`) is the same maths, not the same string: the server's `sameRead` flattening, the training judge's `sameMaths`, or the engine's kind and normal form.

A mark never flips after it is shown. A sure read is final for that ink; changing the ink (writing more, erasing) makes a new read through the normal loop.

## Where it lives

- `ios/Packages/AgathonLive/Sources/AgathonLive/OnDevice/`: the protocol AgathonLive defines (`OnDeviceMathReader`, `OnDeviceLine`), the modes and the admin override, the agreement rules, and `OnDeviceServices`. That class wraps the loop's `LiveServices`, so every read path (the quiet gate, early reads, stacked rows) goes through one policy point.
- `ios/Packages/AgathonLive/Sources/AgathonLive/Loop/LiveLoop+OnDevice.swift`: one recognizer per line that the kid is writing, fed stroke by stroke off the main thread. Lines are joined by pen rhythm. A recognizer is released when its ink changes, when the mode goes off, or (LRU) beyond `OnDeviceTiming.maxLines`. The settled trigger is here too: in `first`, when the read covers every stroke, the pen is up and the line looks finished, it calls `readEarly(.onDeviceSettled)`.
- `ios/Packages/AgathonMyScript/`: the only code that imports the SDK (`libiink`, SPM `exact: 4.5.1`). AgathonLive and its tests never import it; the tests use `FakeOnDeviceReader`.
- The app registers the reader at launch (`OnDeviceReaders.shared = MyScriptSupply.reader(api:)`), a `PreparedOnDeviceReader`: nothing of it is made until a board's mode is not off. Then, in the background: the licence (`GET /api/live/ondevice-license`, kept in the Keychain and asked for again with its version each launch), the math2 assets (On-Demand Resources tag `myscript-math2`, about 14 MB, held for the app's life), and the engine started. Meanwhile, and whenever any step fails (retried after 5 minutes), Mathpix reads and the kid sees nothing.
- Server: `GET /api/live/recognize` returns `onDevice: {reader: "myscript", mode}` from `LIVE_ONDEVICE_READER` (`shadow`, `first`, optionally `myscript:`-prefixed; anything else is off). `GET /api/live/ondevice-license` returns the licence from `MYSCRIPT_CERTIFICATE_B64` to every signed-in user while the switch is not off, to an admin always (their override), and 404 to anyone else; `?have=<version>` answers `unchanged`; 503 when the variable is unset.
- Admin only: Account → "On-device reader (test)" sets a per-iPad override (Server / Off / Shadow / First). It is applied only when the signed-in account is an admin. Kids never see it.

## Secrets (the repo is public)

Neither the certificate nor the assets are ever committed.

- **The licence** lives only in the server env `MYSCRIPT_CERTIFICATE_B64` (the certificate's bytes, base64). `scripts/ios-myscript-setup.sh --env` prints the line from `~/.config/agathon-classroom/myscript/MyCertificate.c` (paste it into Vercel); `--env-local` writes it into `.env.local` for `next dev`. A free testing certificate must never ship to kids: put the production one there once the contract is signed.
- **The assets**: `scripts/ios-myscript-setup.sh` downloads them once (cached in `~/.config/agathon-classroom/myscript`) into the gitignored `ios/Support/Secrets/recognition-assets`, which the app target tags `myscript-math2` (On-Demand Resources: Apple hosts them beside the build, outside the app's download). `scripts/ios-release.sh` runs the setup before archiving. Without them the folder is empty and the app builds and runs as before.
- The setup also writes `ios/Support/Secrets/myscript.cert` from the certificate, for the tests and the bench only; no build phase copies it into the app.

## Licence and connectivity

- The free developer certificate covers 25 devices, for testing only. Shipping to kids needs a signed MyScript contract and its production certificate: set `MYSCRIPT_CERTIFICATE_B64` to it (iPads pick it up at their next launch, by its version).
- iink checks its licence online when it starts and while running, with a 30-day grace period. Offline past the grace period, the engine refuses, `beginLine` returns nil, and every line goes to Mathpix as before.
- The SDK's privacy manifest declares no data collected.

## What the server still sees

In `first`, a sure line never reaches `/api/live/recognize`. So the iPad reports each on-device read (`{lineId, reader, ms, sure, agreed}`) on its next `/api/live/check` (`reads`, at most 60): the route logs them with the check and records an `ondevice_reads` app event with the counts (the admin console's events). They are never sent to the model. A line MyScript read says so in its record (`provider: myscript`); its doubt is asked about and the second reader may look again before a ring, as with Mathpix's. Not reported: the strokes with their reads (no stroke upload), so the corpus grows only from lines that still went to Mathpix.

## Measuring

Free, through `~/whiteboardstaging/sim-run.sh`, with the private corpus (results stay in the corpus folder, never in git):

```
scripts/ios-myscript-setup.sh                       # the licence and the assets
scripts/ios-myscript-bench.sh                       # tests, a synthetic hand, MyScript on the corpus:
                                                    # vs the labels and the cached Mathpix reads, latency,
                                                    # and <label>-reads.json for the replay
ONDEVICE=first ONDEVICE_READS=<…>-reads.json \
  CACHE=~/whiteboardstaging/agathon-corpus/runs/combined/cache.json \
  scripts/ios-realink-bench.sh                      # end-to-end teacher-right with MyScript first (replay)
EXTRA='key=value;…' scripts/ios-myscript-bench.sh   # another engine configuration (e.g. a grammar)
```
