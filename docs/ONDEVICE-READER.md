# The on-device reader (MyScript iink)

MyScript's on-device Math recognizer can be the iPad's first reader of a kid's handwritten maths. It reads each line while the kid writes, so the LaTeX is ready when the pen lifts. Mathpix (`POST /api/live/recognize`) stays as the fallback and the confirmation. All of it sits behind a server switch: with `LIVE_ONDEVICE_READER` unset, nothing changes, and no engine is ever started (so there is no licence check).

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
- The app registers the reader at launch (`OnDeviceReaders.shared = MyScriptReader.fromBundle()`). It is nil when the certificate or the assets are missing from the bundle, and then the app behaves exactly as before.
- Server: `GET /api/live/recognize` returns `onDevice: {reader: "myscript", mode}` from `LIVE_ONDEVICE_READER` (`shadow`, `first`, optionally `myscript:`-prefixed; anything else is off).
- Admin only: Account → "On-device reader (test)" sets a per-iPad override (Server / Off / Shadow / First). It is applied only when the signed-in account is an admin. Kids never see it.

## Secrets (the repo is public)

The certificate and the recognition assets are never committed. `scripts/ios-myscript-setup.sh` fills the gitignored `ios/Support/Secrets/`:

1. Put MyScript's `MyCertificate.c` in `~/.config/agathon-classroom/myscript/` (mode 600). The script also looks in `~/Downloads`.
2. Run `scripts/ios-myscript-setup.sh`. It converts the certificate's byte array to `myscript.cert`, and downloads (once, cached) and copies the math2 assets. `--check` reports what is there.
3. A build phase copies both into the app only when both exist. `scripts/ios-release.sh` runs the setup before archiving.

## Licence and connectivity

- The free developer certificate covers 25 devices, for testing only. Shipping to kids needs a signed MyScript contract and its production certificate. Swap the file and rerun the setup.
- iink checks its licence online when it starts and while running, with a 30-day grace period. Offline past the grace period, the engine refuses, `beginLine` returns nil, and every line goes to Mathpix as before.
- The SDK's privacy manifest declares no data collected.

## What the server no longer sees

In `first`, a sure line never reaches `/api/live/recognize`. The LaTeX still reaches the server through `/api/live/check`, but the server loses the recognize record: the strokes with their read (admin replay, the Issues tab's recognizer issues), the recognizer cost and latency events, and the stroke/read pairs that learning and the corpus come from. The cheap fix: an optional `reads: [{lineId, reader, ms, sure, agreed}]` on the check request, logged with the check (a few lines on each side, no new route), and a sampled background upload of the strokes for lines the kid corrected. In `shadow`, every line still goes to the server.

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
