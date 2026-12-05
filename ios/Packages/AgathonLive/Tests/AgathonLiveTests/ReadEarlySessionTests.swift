import AgathonBoard
import AgathonBrain
import AgathonKit
import Foundation
import Testing
@testable import AgathonLive

/// Reading on a guess with a flat-priced reader (a live Mathpix strokes session; docs/IPAD-SPEED.md):
/// a finished-looking line is read right after the pen lifts, its mark lands no sooner than the
/// kid's pause allows; the hover lands it at once; new ink drops it; any other line is read ahead of
/// its gate and the gate takes the reply. Without a flat-priced reader nothing changes (ReadEarlyTests).
@MainActor
@Suite(.serialized)
struct ReadEarlySessionTests {
    func session() async -> Harness {
        let h = Harness()
        h.services.flatReads = true
        await h.start()
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        return h
    }

    @Test func aFinishedLineIsReadAtOnceAndItsTickWaitsForTheKidsPause() async throws {
        let h = await session()
        let before = h.services.recognizeRequests.count
        await h.write("2x = 8", at: Vec2(200, 220))
        await h.pass(LiveTiming.prefetchMs + 1)
        #expect(h.services.recognizeRequests.count == before + 1, "read on a guess right after the pen lifted")
        #expect(h.board.mark(on: "2x = 8") == nil, "the reply is in, the tick waits: the kid may still be writing")
        await h.pass(PenRhythm.defaultDelayMs - LiveTiming.prefetchMs - 10)
        #expect(h.board.mark(on: "2x = 8") == nil)
        await h.pass(12)
        #expect(h.board.mark(on: "2x = 8") == .tick, "ticked at the kid's pause (450 ms before their rhythm is known), the read already in")
        await h.pass(1_000)
        #expect(h.services.recognizeRequests.count == before + 1, "the gate takes the same read: nothing read twice")
        #expect(h.loop.metrics.readsGuessed >= 1)
    }

    @Test func thePencilLeavingTheLineLandsTheGuessAtOnce() async throws {
        let h = await session()
        let before = h.services.recognizeRequests.count
        await h.write("2x = 8", at: Vec2(200, 220))
        await h.pass(LiveTiming.prefetchMs + 5)
        #expect(h.board.mark(on: "2x = 8") == nil)
        h.board.onHover?(AgathonBrain.Point(x: 210, y: 400))
        await h.pass(5)
        #expect(h.board.mark(on: "2x = 8") == .tick, "the pen left the line: the reply waiting is used now")
        #expect(h.services.recognizeRequests.count == before + 1, "the hover asks nothing again")
    }

    @Test func newInkDropsTheGuessAndOnlyTheWholeLineIsMarked() async throws {
        // a board of its own: the same line written again elsewhere would be read from the cache
        let h = Harness()
        h.services.flatReads = true
        await h.start()
        let before = 0
        let ink = KidHands.strokes("2x + 3 = 11", at: Vec2(200, 300))
        let first = h.board.kidWrites(Array(ink.prefix(9)))
        await h.register(first, reads: "2x + 3 = 1")
        await h.pass(LiveTiming.prefetchMs + 100)
        #expect(h.services.recognizeRequests.count == before + 1, "`2x + 3 = 1` looks finished: read on a guess")
        let last = h.board.kidWrites(Array(ink.suffix(1)))
        await h.register(first + last, reads: "2x + 3 = 11")
        await h.pass(1_500)
        #expect(h.board.lineRecords.allSatisfy { $0.latex != "2x + 3 = 1" }, "the half line's reply is never a line's reading")
        #expect(h.loop.lines.values.first?.latex == "2x + 3 = 11")
        #expect(h.loop.metrics.ticksTakenBack == 0, "no tick came and went")
        #expect(h.services.recognizeRequests.count == before + 2)
    }

    @Test func aLineWithNoRelationIsReadAheadOfItsGate() async throws {
        let h = Harness()
        h.services.flatReads = true
        await h.start()
        let ink = KidHands.strokes("2x + 3 = 11", at: Vec2(200, 150))
        let ids = h.board.kidWrites(Array(ink.prefix(6)))
        await h.register(ids, reads: "2x + 3")
        await h.pass(LiveTiming.quietMs - LiveTiming.aheadLeadMs - 5)
        #expect(h.services.recognizeRequests.isEmpty, "no `=`: no guess at once")
        await h.pass(10)
        #expect(h.services.recognizeRequests.count == 1, "read a little before the gate")
        #expect(h.loop.lines.values.first?.latex.isEmpty ?? true, "nothing shown before the gate")
        await h.pass(LiveTiming.aheadLeadMs + 50)
        #expect(h.loop.lines.values.first?.latex == "2x + 3", "the gate took the reply waiting for it")
        #expect(h.services.recognizeRequests.count == 1)
    }

    @Test func aPenDownReadiesTheReader() async throws {
        let h = Harness()
        await h.start()
        h.board.onPen?(true)
        h.board.onPen?(false)
        h.board.onPen?(true)
        #expect(h.services.prepared == 2, "every pen-down asks the reader to be ready (it decides what that costs)")
    }

    @Test func withoutAFlatReaderNothingIsReadOnAGuess() async throws {
        let h = Harness()
        await h.start()
        await h.write("2x + 3 = 11", at: Vec2(200, 120))
        await h.pass(700)
        let before = h.services.recognizeRequests.count
        await h.write("2x = 8", at: Vec2(200, 220))
        await h.pass(LiveTiming.prefetchMs + 1)
        #expect(h.services.recognizeRequests.count == before, "priced per read: the read waits for the kid's pause")
        #expect(h.loop.metrics.readsGuessed == 0)
    }
}
