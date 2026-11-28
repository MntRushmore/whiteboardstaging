import AgathonBoard
import AgathonBrain
import AgathonKit
import Foundation
import Testing
@testable import AgathonLive

/// A line that stops part-way (`2x +`, `36 + 2 =` with no answer wanted) is held at the gate instead
/// of half of it being read: it is read when the kid writes on, stops (the settle), or asks.
/// (A slow writer's quiet gate used to read `2x +`, `2x + 3`, `2x + 3 =`, … one read per pause.)
@MainActor
@Suite(.serialized)
struct UnfinishedLineTests {
    /// The page boxes of the first `n` strokes of `latex` in `hand`.
    static func boxes(_ latex: String, hand: String = "clean", first n: Int? = nil) -> [BrainRect] {
        let ink = KidHands.strokes(latex, hand: hand, at: Vec2(200, 150))
        return ink.prefix(n ?? ink.count).map { pts in
            let xs = pts.map(\.x), ys = pts.map(\.y)
            return BrainRect(x: xs.min()!, y: ys.min()!, w: xs.max()! - xs.min()!, h: ys.max()! - ys.min()!)
        }
    }

    // MARK: - the shape

    @Test(arguments: ["clean", "slanted", "steep", "messy"])
    func operatorsAtTheEndOfALineAreUnfinished(hand: String) {
        // `2x + 3 = 11` is written 2, x, x, −, |, 3, −, −, 1, 1
        func ends(_ n: Int, answer: Bool = false) -> Bool {
            LineShape.endsMidExpression(Self.boxes("2x + 3 = 11", hand: hand, first: n), answerAfterEquals: answer)
        }
        #expect(ends(4), "`2x -`: the bar of the plus, or a minus")
        #expect(ends(5), "`2x +`")
        #expect(!ends(6), "`2x + 3` may be all there is")
        #expect(ends(7), "`2x + 3 -`: the first bar of the `=`")
        #expect(ends(8), "`2x + 3 =`, no answer wanted")
        #expect(!ends(8, answer: true), "`2x + 3 =` is finished when an answer is wanted after it")
        #expect(!ends(9) && !ends(10))
        #expect(!LineShape.endsMidExpression(Self.boxes("36 + 2 =", hand: hand), answerAfterEquals: true))
        #expect(LineShape.endsMidExpression(Self.boxes("36 + 2 =", hand: hand), answerAfterEquals: false))
    }

    @Test func finishedLinesAndOtherShapesAreNot() {
        for line in ["2x = 8", "x = 5", "3x - 5 = 10", "5x + 2 = 17", "\\frac{3}{4} + \\frac{1}{8} = \\frac{7}{8}"] {
            #expect(!LineShape.endsMidExpression(Self.boxes(line), answerAfterEquals: false), "\(line)")
        }
        // a lone bar is no line of work (the rule under a stacked sum, a fraction bar on its own)
        #expect(!LineShape.endsMidExpression([BrainRect(x: 0, y: 40, w: 120, h: 2)], answerAfterEquals: false))
        // a long rule after a number is not a minus
        let digit = BrainRect(x: 0, y: 0, w: 14, h: 26)
        #expect(!LineShape.endsMidExpression([digit, BrainRect(x: 30, y: 13, w: 120, h: 2)], answerAfterEquals: false))
        #expect(LineShape.endsMidExpression([digit, BrainRect(x: 30, y: 13, w: 14, h: 1)], answerAfterEquals: false))
        // a `t` (crossed near its top) is not a `+`
        let t = [digit, BrainRect(x: 34, y: 0, w: 1, h: 26), BrainRect(x: 28, y: 5, w: 13, h: 1)]
        #expect(!LineShape.endsMidExpression(t, answerAfterEquals: false))
        // a plus crossed at its middle is
        let plus = [digit, BrainRect(x: 34, y: 6, w: 1, h: 14), BrainRect(x: 28, y: 13, w: 13, h: 1)]
        #expect(LineShape.endsMidExpression(plus, answerAfterEquals: false))
        // a crossed `7` (its stem slants, the bar across its middle) is not
        let seven = [digit, BrainRect(x: 30, y: 0, w: 10, h: 26), BrainRect(x: 30, y: 12, w: 12, h: 1)]
        #expect(!LineShape.endsMidExpression(seven, answerAfterEquals: false))
    }

    @Test func anEarlyReadNeverStartsOnALineThatStopsPartWay() {
        let all = Self.boxes("2x + 3 = 11")
        // `2x + 3 = 11 -`: past its `=`, but stopping on a bar
        let minus = BrainRect(x: all.map(\.maxX).max()! + 14, y: all[0].y + 13, w: 18, h: 1)
        #expect(LineShape.looksFinished(all, last: all.last!, answerAfterEquals: false))
        // its shape alone looks finished (past its `=`), as before; the early read refuses it because it
        // stops part-way, and only while lines are held (`holdsUnfinished`, `readEarly`)
        #expect(LineShape.looksFinished(all + [minus], last: minus, answerAfterEquals: false))
        #expect(LineShape.endsMidExpression(all + [minus], answerAfterEquals: false))
    }

    // MARK: - the loop

    /// The kid writes strokes `from..<to` of `latex`, read as `reads`.
    @discardableResult
    func writeStrokes(_ h: Harness, _ latex: String, _ range: Range<Int>, reads: String, written: [RecordID] = []) async -> [RecordID] {
        let ink = KidHands.strokes(latex, at: Vec2(200, 150))
        let ids = written + h.board.kidWrites(Array(ink[range]))
        await h.register(ids, reads: reads)
        return ids
    }

    @Test func aSlowWritersLineIsReadOnceItIsWorthReading() async throws {
        let h = Harness()
        await h.start()
        // `2x +`, then a long pause: nothing worth reading yet
        var ids = await writeStrokes(h, "2x + 3 = 11", 0..<5, reads: "2x +")
        await h.pass(1_000)
        #expect(h.services.recognizeRequests.isEmpty, "`2x +` is held, not read")
        #expect(h.loop.metrics.linesHeld == 1)
        #expect(h.loop.unfinishedLines.count == 1)
        // `2x + 3`: may be all there is, read at the gate as before
        ids = await writeStrokes(h, "2x + 3 = 11", 5..<6, reads: "2x + 3", written: ids)
        await h.pass(1_000)
        #expect(h.services.recognizeRequests.count == 1)
        #expect(h.loop.unfinishedLines.isEmpty)
        // `2x + 3 =` and another pause: held again
        ids = await writeStrokes(h, "2x + 3 = 11", 6..<8, reads: "2x + 3 =", written: ids)
        await h.pass(1_000)
        #expect(h.services.recognizeRequests.count == 1, "`2x + 3 =` is held")
        // the answer: read and ticked
        ids = await writeStrokes(h, "2x + 3 = 11", 8..<10, reads: "2x + 3 = 11", written: ids)
        await h.pass(1_000)
        #expect(h.services.recognizeRequests.count == 2, "two reads for the line, not four")
        #expect(h.loop.lines.values.first?.latex == "2x + 3 = 11")
        #expect(h.board.mark(on: "2x + 3 = 11") == nil, "the kid's own first line heads its work: read whole, and no mark")
    }

    @Test func aHeldLineIsReadWhenTheKidStops() async throws {
        let h = Harness()
        await h.start()
        await writeStrokes(h, "2x + 3 = 11", 0..<5, reads: "2x +")
        await h.pass(1_000)
        #expect(h.services.recognizeRequests.isEmpty)
        // the settle (2.5 s with no ink anywhere): the kid has stopped, the line is read as it is
        await h.pass(1_700)
        #expect(h.services.recognizeRequests.count == 1)
        #expect(h.loop.unfinishedLines.isEmpty)
        #expect(h.loop.lines.values.first?.latex == "2x +")
    }

    @Test func helpMeReadsAHeldLineAndActsOnIt() async throws {
        let h = Harness(mode: .feedback)
        await h.start()
        await h.write("36 + 2 =", at: Vec2(200, 150))
        await h.pass(800)
        #expect(h.services.recognizeRequests.isEmpty, "`36 + 2 =` in Hint: held")
        let id = try #require(h.loop.unfinishedLines.first)
        #expect(h.loop.awaitingRead(id), "Help me sees it as a line being read")
        h.loop.helpMe()
        await h.pass(200)
        #expect(h.services.recognizeRequests.count == 1, "read at once for the ask")
        #expect(h.loop.lines[id]?.latex == "36 + 2 =", "Help acts on the line as written")
        #expect(h.board.mark(on: "36 + 2 =") != .question, "no \"?\" for a line that was only waiting")
    }

    @Test func solveItReadsAHeldLineFirst() async throws {
        let h = Harness(mode: .feedback)
        await h.start()
        await h.write("36 + 2 =", at: Vec2(200, 150))
        await h.pass(800)
        #expect(h.services.recognizeRequests.isEmpty)
        h.loop.solveIt()
        await h.pass(300)
        #expect(h.services.recognizeRequests.count == 1)
        #expect(h.loop.lines.values.first?.latex == "36 + 2 =")
    }

    @Test func solveModeAndTheSwitchOffReadAtTheGate() async throws {
        let solve = Harness(mode: .answer)
        await solve.start()
        await solve.write("36 + 2 =", at: Vec2(200, 150))
        await solve.pass(800)
        #expect(solve.services.recognizeRequests.count == 1, "Solve answers a bare `=`: it is finished")

        let off = Harness()
        off.loop.holdsUnfinished = false
        await off.start()
        await writeStrokes(off, "2x + 3 = 11", 0..<5, reads: "2x +")
        await off.pass(800)
        #expect(off.services.recognizeRequests.count == 1, "with the hold off, the gate reads it as before")
        #expect(off.loop.metrics.linesHeld == 0)
    }

    @Test func checkWhenDoneTakesAHeldLine() async throws {
        let h = Harness(mode: .feedback, checking: .whenDone)
        await h.start()
        await h.write("36 + 2 =", at: Vec2(200, 150))
        await h.pass(800)
        #expect(h.services.recognizeRequests.isEmpty)
        h.loop.checkPage()
        await h.pass(300)
        #expect(h.services.recognizeRequests.count == 1, "Check reads it before it checks")
        #expect(h.loop.unfinishedLines.isEmpty)
    }
}
