import AgathonBoard
import AgathonBrain
import Foundation

/// Check when done (docs/PROBLEM-PAGES.md): the tutor reads every line as it is written but says
/// nothing about it until the kid is done — they write in the answer spot, tap Check, stop for a long
/// pause (Auto on), or ask for help. Then every finished line on the page is released and marked: small
/// ticks on right steps, the first real slip ringed with a hint. A line is held again when its reading
/// changes. "As I go" (the grown-ups' switch) is the tutor as it was: every line marked once read.
extension LiveLoop {
    // MARK: - held lines

    var checksWhenDone: Bool { settings.checking == .whenDone }

    /// The line waits for a check: its reading is not the one it was checked at.
    func isHeld(_ st: LiveLine) -> Bool {
        checksWhenDone && !st.latex.isEmpty && pages.released[st.id] != st.latex
    }

    /// What `render` does for a held line: nothing the kid sees but its "I read" — no mark (one from an
    /// earlier reading comes off), no verdict shown, no "Graph it". The learning record hears it when
    /// it is checked.
    func renderHeld(_ st: LiveLine) {
        syncMark(st, nil, learn: false)
        updateVerdict(st, "none")
        withdrawGraphOffer(st.id)
        refreshPage()
    }

    /// Work on the page not checked yet (or still being read) — or on another page of its problem
    /// ("More room": a check here checks there too).
    func hasUncheckedWork() -> Bool {
        guard checksWhenDone else { return false }
        return lines.values.contains { !$0.latex.isEmpty && isHeld($0) } || anyAwaitingRead || !pages.applying.isEmpty || !dirtyStrokes.isEmpty
            || heldOnOtherPages()
    }

    // MARK: - checking

    /// Check: the kid says they are done.
    public func checkPage() {
        check(.button)
    }

    /// A check: the lines still being read (or waiting in the quiet gate) are read first, then every
    /// finished line on the page is released and marked.
    func check(_ reason: CheckReason) {
        guard started, settings.enabled, settings.mode != .off else { return }
        pages.pauseTimer?.cancel()
        pages.pauseTimer = nil
        if reason == .answer || reason == .button {
            pages.answerTimer?.cancel()
            pages.answerTimer = nil
        }
        if lines.isEmpty && dirtyStrokes.isEmpty {
            // nothing here yet: the work on the problem's other pages ("More room")
            if heldOnOtherPages() {
                checkOtherPages(reason)
            } else if reason == .button {
                say(LiveCopy.Pages.nothingToCheck)
            }
            return
        }
        if anyAwaitingRead || !pages.applying.isEmpty || !dirtyStrokes.isEmpty || (rt.values.contains { $0.readRetryTimer != nil }) {
            // the strongest reason waits (a tap beats a pause)
            if pages.pendingCheck == nil || reason == .button { pages.pendingCheck = reason }
            if (!dirtyStrokes.isEmpty || !unfinishedLines.isEmpty) && !penDown && !board.isPenDown {
                // the check takes lines that stop part-way as they are
                releasesUnfinished = true
                quietTimer?.cancel()
                quietTimer = nil
                pendingRewrite = false
                flush()
            }
            pages.pendingCheckTimer?.cancel()
            pages.pendingCheckTimer = scheduler.after(PageTiming.readWaitMs) { [weak self] in self?.runPendingCheck(force: true) }
            return
        }
        if reason == .button && !connectivity.isOnline && lines.values.contains(where: { $0.latex.isEmpty && $0.provider == .none }) {
            say(LiveCopy.Pages.checkOffline)
        }
        runCheck(reason)
    }

    /// A check that waited for reads: run it once they are in (`force`: the wait ran out).
    func runPendingCheck(force: Bool = false) {
        guard let reason = pages.pendingCheck else { return }
        guard force || (!anyAwaitingRead && pages.applying.isEmpty && dirtyStrokes.isEmpty && !(rt.values.contains { $0.readRetryTimer != nil })) else { return }
        pages.pendingCheck = nil
        pages.pendingCheckTimer?.cancel()
        pages.pendingCheckTimer = nil
        runCheck(reason)
    }

    /// Releases every finished line on the page and marks it.
    func runCheck(_ reason: CheckReason) {
        let now = scheduler.now
        pages.checkedAt = now
        // what this check could not take (a line still being read or written) is taken by the long
        // pause, which the check had stopped, or else by the safety net
        defer {
            pauseAgainAfterCheck()
            armSafetyNet()
            // a problem over more pages ("More room"): its other pages are checked too
            checkOtherPages(reason)
        }
        var released: [LiveLine] = []
        for st in lines.values.sorted(by: { ($0.column, $0.row) < ($1.column, $1.row) }) where !st.latex.isEmpty {
            if unfinished(st, reason: reason, now: now) { continue }
            release(st)
            released.append(st)
        }
        // a line the tutor could not read gets its "?" now, with the other marks (`questionWaitsForCheck`)
        for st in lines.values where st.latex.isEmpty && !awaitingRead(st.id) && !offlineQueue.contains(st.id) {
            if (penDown || board.isPenDown) && penLineId == st.id { continue }
            if rt[st.id]?.unreadableShown == true {
                syncMark(st, .question, "unread")
            } else {
                render(st.id)
            }
        }
        guard !released.isEmpty else {
            if reason == .button && !heldOnOtherPages() { say(LiveCopy.Pages.nothingToCheck) }
            refreshPage()
            return
        }
        // a check is the kid's own ask: with Auto off these lines are marked too
        for st in released { askedLines[st.id] = st.latex }
        finishStacks(released, reason: reason)
        for st in released { render(st.id) }
        afterCheck(released.compactMap { lines[$0.id] }, reason: reason)
    }

    /// The line is checked at its reading now (saved on its record, so a board opened again keeps
    /// its marks without a new check).
    func release(_ st: LiveLine) {
        guard pages.released[st.id] != st.latex else { return }
        pages.released[st.id] = st.latex
        persistLine(st.id)
    }

    /// Check when done: a "?" (a line the tutor cannot read) waits for the check like every other mark.
    /// On a line still being written it is noise — the read of half a line fails — and it told a kid
    /// mid-line that the tutor could not read them (the real-ink bench: 71 "?"s on half-written lines,
    /// every one of them). True while the line has ink newer than the last check.
    func questionWaitsForCheck(_ st: LiveLine) -> Bool {
        guard checksWhenDone, settings.enabled, settings.mode != .off else { return false }
        let last = st.ink.strokeIds.compactMap { pages.strokeAt[$0] }.max() ?? -.infinity
        return last > pages.checkedAt
    }

    /// Releases the finished lines of one column (Help me on a line there; a reading fixed there).
    func releaseColumn(_ column: Int, reason: CheckReason) {
        guard checksWhenDone else { return }
        let now = scheduler.now
        for st in columnLines(column) where !st.latex.isEmpty && isHeld(st) && !unfinished(st, reason: reason, now: now) {
            release(st)
            askedLines[st.id] = st.latex
            render(st.id)
        }
    }

    /// A line still being written, or that asks for what comes next: never judged (docs: "Never
    /// judge an unfinished line").
    func unfinished(_ st: LiveLine, reason: CheckReason, now: Double) -> Bool {
        if awaitingRead(st.id) || offlineQueue.contains(st.id) { return true }
        if st.analysis?.kind == "incomplete" || LivePolicy.isAnswerStart(st.latex) { return true }
        // `4x =`: the kid has not written its other side (Solve, or the grown-ups' answers, answer it)
        if LivePolicy.endsWithRelation(st.latex) && settings.mode != .answer && !settings.answerOnEquals { return true }
        // (the safety net: no ink for longer than the long pause, so a pen still "down" is a touch
        // left on the board, not the kid writing)
        if reason != .idle && (penDown || board.isPenDown) && penLineId == st.id { return true }
        if reason == .pause || reason == .answer {
            let last = st.ink.strokeIds.compactMap { pages.strokeAt[$0] }.max() ?? -.infinity
            if now - last < PageTiming.unfinishedMs { return true }
        }
        return false
    }

    /// After the marks: one hint (the first real slip on the page), a kind word when all is right so
    /// far, Auto's model checks of what the engine could not judge.
    func afterCheck(_ released: [LiveLine], reason: CheckReason) {
        let slip = released.first { st in
            (st.analysis?.verdict == "mismatch" || st.isModelFlagged) && !unsureOfProblem(st) && !pages.ownHeads.contains(st.id)
        }
        if let slip {
            // a misread more likely than a slip (`misreadLikely`: 14 read as 4) is asked about, not hinted at
            if readingInDoubt(slip) || slip.analysis?.misreadLikely == true {
                askAboutReading(slip)
            } else if settings.mode == .feedback && hints.isEmpty {
                hint(slip)
            }
        } else if !pages.solved && released.contains(where: { pages.partial.contains($0.id) }) {
            say(LiveCopy.Pages.oneAnswer)
        } else if !pages.solved && !released.contains(where: { $0.analysis?.solved == true }) && reason != .pause && reason != .idle {
            let answerSpot = board.currentProblemPage.map { $0.kind == .problem && $0.answer } ?? false
            say(answerSpot ? LiveCopy.Pages.keepGoingAnswer : LiveCopy.Pages.keepGoing)
        }
        autoChecks(column: nil, stopped: true)
        refreshPage()
    }

    /// For the Debug probe: why work is unchecked (the pen, the timers, the reads, each held line and
    /// what would keep it out of a check now).
    public var checkDiagnosis: String {
        let now = scheduler.now
        // tenths of a second since `t` (never: "-")
        func ago(_ t: Double) -> String { t.isFinite ? "\(Int((now - t) / 100))ds" : "-" }
        let timers = [pages.pauseTimer != nil ? "pause" : nil, pages.answerTimer != nil ? "answer" : nil, pages.netTimer != nil ? "net" : nil,
                      pages.pendingCheck.map { "pending:\($0)" }].compactMap { $0 }.joined(separator: ",")
        let held = lines.values.filter { !$0.latex.isEmpty && isHeld($0) }.map { st -> String in
            var why: [String] = []
            if reading.contains(st.id) { why.append("reading") }
            if unfinishedLines.contains(st.id) { why.append("unfinished") }
            if pages.applying.contains(st.id) { why.append("applying") }
            if st.analysis == nil { why.append("noAnalysis") } else if st.analysis?.kind == "incomplete" { why.append("incomplete") }
            if (penDown || board.isPenDown) && penLineId == st.id { why.append("penOn") }
            let last = st.ink.strokeIds.compactMap { pages.strokeAt[$0] }.max() ?? -.infinity
            why.append("ink\(ago(last))")
            return "\(st.latex)[\(why.joined(separator: ","))]"
        }.joined(separator: " ")
        let net = pages.lastSafetyNet.map { " net[\($0)]" } ?? ""
        return "pen \(penDown ? "d" : "u")\(board.isPenDown ? "D" : "U") timers \(timers.isEmpty ? "-" : timers) reading \(reading.count) applying \(pages.applying.count) dirty \(dirtyStrokes.count) lastInk \(ago(pages.lastInkAt)) held \(held.isEmpty ? "-" : held)\(net)"
    }

    // MARK: - triggers

    /// The kid's ink on the page changed (`storeChanged`): the long pause starts again, a stroke in the
    /// answer spot starts its quiet, the chips step aside.
    func pageInk(fresh: StrokeRecord?, changed ids: [String]) {
        let now = scheduler.now
        pages.lastInkAt = now
        for id in ids { pages.strokeAt[id] = now }
        hideChips()
        guard checksWhenDone, settings.enabled, settings.mode != .off else { return }
        pages.pauseTimer?.cancel()
        pages.pauseTimer = settings.auto ? scheduler.after(PageTiming.checkPauseMs) { [weak self] in self?.pauseCheck() } : nil
        armSafetyNet()
        if let fresh, inAnswerSpot(StrokeBounds.of(fresh)) {
            pages.answerTimer?.cancel()
            pages.answerTimer = scheduler.after(PageTiming.answerQuietMs) { [weak self] in self?.answerCheck() }
        }
        refreshPage()
    }

    /// After a check that left work unchecked, the long pause after the last ink is still to come
    /// (Auto on): a line read or finished just after the check is checked then, not left held.
    func pauseAgainAfterCheck() {
        guard checksWhenDone, settings.auto, settings.enabled, settings.mode != .off, pages.pauseTimer == nil, hasUncheckedWork() else { return }
        let due = pages.lastInkAt + PageTiming.checkPauseMs - scheduler.now
        guard due > 0 else { return }
        pages.pauseTimer = scheduler.after(due) { [weak self] in self?.pauseCheck() }
    }

    /// A read that lands after the long pause went by (offline then back, the offline queue's own
    /// replays, a slow network): the pause's check and the safety net both ran while the line was
    /// still unread, found nothing held, and nothing would ever check it — read, never ticked, until
    /// the kid wrote again or tapped Check (the v1 speed lane's network-back flake). The pause's
    /// check runs now, as it would have.
    func pauseCheckIfPast() {
        guard checksWhenDone, settings.auto, settings.enabled, settings.mode != .off, pages.pauseTimer == nil,
              pages.lastInkAt.isFinite, scheduler.now - pages.lastInkAt >= PageTiming.checkPauseMs else { return }
        pages.pauseTimer = scheduler.after(0) { [weak self] in self?.pauseCheck() }
    }

    // MARK: - the safety net

    /// Work a kid could be left waiting on (Check showing, nothing happening) is checked anyway: the
    /// long pause and a margin after the last ink, with Auto on, once per stretch of ink. Whatever
    /// held it (a touch left on the board keeping the pen "down", a read put on its line just as a
    /// check ran, a timer lost) is noted for the Debug probe and the log.
    func armSafetyNet() {
        guard checksWhenDone, settings.auto, settings.enabled, settings.mode != .off,
              pages.lastInkAt.isFinite, pages.netFiredFor != pages.lastInkAt else { return }
        let due = pages.lastInkAt + PageTiming.checkPauseMs + PageTiming.safetyMarginMs - scheduler.now
        pages.netTimer?.cancel()
        pages.netTimer = scheduler.after(max(due, 500)) { [weak self] in self?.safetyNetCheck() }
    }

    func safetyNetCheck() {
        pages.netTimer = nil
        guard started, checksWhenDone, settings.auto, settings.enabled, settings.mode != .off,
              pages.lastInkAt.isFinite, pages.netFiredFor != pages.lastInkAt else { return }
        let quiet = scheduler.now - pages.lastInkAt
        let wait = PageTiming.checkPauseMs + PageTiming.safetyMarginMs
        if quiet < wait {
            pages.netTimer = scheduler.after(wait - quiet) { [weak self] in self?.safetyNetCheck() }
            return
        }
        // a read in flight ends one way or another (its own timeouts): the net waits for it
        if anyAwaitingRead || !pages.applying.isEmpty || !dirtyStrokes.isEmpty || rt.values.contains(where: { $0.readRetryTimer != nil }) {
            // (a held line is read at the settle, long before the net)
            pages.netTimer = scheduler.after(1_000) { [weak self] in self?.safetyNetCheck() }
            return
        }
        guard hasUncheckedWork(), lines.values.contains(where: { !$0.latex.isEmpty && isHeld($0) }) || heldOnOtherPages() else { return }
        pages.netFiredFor = pages.lastInkAt
        let why = checkDiagnosis
        pages.lastSafetyNet = why
        Self.log.notice("live: the safety net checked the page: \(why, privacy: .public)")
        check(.idle)
    }

    /// A long pause with no ink.
    func pauseCheck() {
        pages.pauseTimer = nil
        guard checksWhenDone, settings.auto, settings.enabled, settings.mode != .off else { return }
        if penDown || board.isPenDown {
            pages.pauseTimer = scheduler.after(1_000) { [weak self] in self?.pauseCheck() }
            return
        }
        guard hasUncheckedWork() else { return }
        check(.pause)
    }

    /// The answer spot has been quiet a moment since a stroke there.
    func answerCheck() {
        pages.answerTimer = nil
        guard checksWhenDone, settings.enabled, settings.mode != .off else { return }
        if penDown || board.isPenDown {
            pages.answerTimer = scheduler.after(500) { [weak self] in self?.answerCheck() }
            return
        }
        check(.answer)
    }

    /// `box` (page units) is written in the page's answer spot.
    func inAnswerSpot(_ box: BrainRect) -> Bool {
        // (on the problem's last page: "More room" moves it on)
        guard let page = board.currentProblemPage, page.kind == .problem, page.hasAnswerSpot else { return false }
        let local = ProblemPageLayout.unplace(box.box, from: board.screenRect.box)
        return ProblemPageLayout.isInAnswer(local)
    }

    // MARK: - the page's state

    /// The page on show, its action corner (Check, Next), its chips and its offer, from what the loop
    /// knows now. Cheap; called whenever something it shows may have changed.
    func refreshPage() {
        guard started else { return }
        let page = board.currentProblemPage
        if pages.page != page { pages.page = page }
        let solvedHere = lines.values.contains { st in
            st.analysis?.solved == true && !isHeld(st) && ownHeadAbove(st) == nil && rt[st.id]?.markKey?.hasPrefix("check:") == true
                && !ringedAfter(st)
        }
        let solved = solvedHere && !elsewhere().ringedLater || solvedOnOtherPages()
        pages.solved = solved
        let action: PageAction?
        if let page, page.kind == .problem, page.inSet, solved {
            action = .next(last: page.isLast)
        } else if settings.enabled && settings.mode != .off && page?.kind != .done && hasUncheckedWork()
                    && (lines.values.contains(where: { !$0.latex.isEmpty }) || heldOnOtherPages()) {
            action = .check
        } else {
            action = nil
        }
        if pages.action != action { pages.action = action }
        // "More room": the page is getting full
        let room = wantsMoreRoom(page, solved: solved)
        if pages.moreRoom != room { pages.moreRoom = room }
        refreshReadings()
        refreshOffer()
        if page?.kind == .done { refreshSetProblems() } else if !pages.setProblems.isEmpty { pages.setProblems = [] }
    }

    /// A line after this one in its column is ringed: the answer the kid ended on is wrong, whatever a
    /// line above it solved (`x = 3 - 7` ticked, then `x = 4` ringed: no Next yet).
    func ringedAfter(_ st: LiveLine) -> Bool {
        columnLines(st.column).contains { $0.row > st.row && rt[$0.id]?.markKey?.hasPrefix("circle:") == true }
    }

    /// The "I read" chips step aside while the pen writes, and come back a moment after.
    func hideChips() {
        if !pages.chipsHidden { pages.chipsHidden = true }
        pages.chipsTimer?.cancel()
        pages.chipsTimer = scheduler.after(PageTiming.chipsBackMs) { [weak self] in
            guard let self else { return }
            if self.penDown || self.board.isPenDown {
                self.hideChips()
                return
            }
            self.pages.chipsHidden = false
        }
    }
}
