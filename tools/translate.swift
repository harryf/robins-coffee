// Translates short texts with Apple's Translation framework, on this Mac only: a language
// pack that is not installed is never downloaded, and nothing goes to the network.
// Reads one JSON object on standard input (never text on the command line):
//   {"source": "en", "targets": ["de", "fr", "it"], "texts": ["A cup of coffee."]}
// and prints one JSON object with the source language and one entry per target language:
//   {"source": "en", "results": {"de": {"status": "ok", "texts": ["Eine Tasse Kaffee."]}, "fr": {"status": "missing"}}}
// status is "ok" (the pack is installed; texts holds one translation per input text, in
// order), "missing" (the system knows the pair but its pack is not on this Mac),
// "unsupported" (the system cannot translate that pair at all), "old_mac" (macOS older
// than 15) or "failed" (with "error"). With no texts it only says which packs are there.
// A source of "auto" means the texts' language is not known: Apple's NaturalLanguage
// framework recognises it on this Mac first, and "source" in the answer names it.
// macOS 15 hands out a translation session only to a SwiftUI view, so the helper puts a
// view of one point into a window that is never shown and translates inside it. macOS 26
// could do without the view, but one way for both means the way the bar's Mac takes is
// the way that runs on every Mac that works on this code.
// Built and run by src/translate.ts:
//   swiftc -O tools/translate.swift -o .cache/translate && .cache/translate < request.json
import AppKit
import Foundation
import NaturalLanguage
import SwiftUI
#if canImport(Translation)
import Translation
#endif

struct Ask: Decodable {
  let source: String
  let targets: [String]
  let texts: [String]
}

func fail(_ why: String) -> Never {
  FileHandle.standardError.write("\(why)\n".data(using: .utf8)!)
  exit(2)
}

#if canImport(Translation)
/// The view nobody sees: SwiftUI gives it a session for the pair and it hands the session on.
@available(macOS 15.0, *)
struct Carrier: View {
  let pair: TranslationSession.Configuration
  let work: (TranslationSession) async -> Void
  var body: some View {
    Color.clear.frame(width: 1, height: 1).translationTask(pair) { session in await work(session) }
  }
}

/// Whether the pack for a pair is on this Mac. Right after the Mac's translation service
/// wakes up it can answer "not installed" for a pack that is there, so the first such
/// answer of a run is asked again, a few times, before it is believed.
@available(macOS 15.0, *)
@MainActor final class Packs {
  private let availability = LanguageAvailability()
  private var awake = false
  func status(from source: Locale.Language, to target: Locale.Language) async -> LanguageAvailability.Status {
    var answer = await availability.status(from: source, to: target)
    var tries = 0
    while !awake, answer == .supported, tries < 3 {
      try? await Task.sleep(nanoseconds: 400_000_000)
      answer = await availability.status(from: source, to: target)
      tries += 1
    }
    awake = true
    return answer
  }
}

/// One translation per text, in order, through a session that a hidden view was given.
@available(macOS 15.0, *)
@MainActor func translate(_ texts: [String], from source: Locale.Language, to target: Locale.Language, in window: NSWindow) async throws -> [String] {
  let result: Result<[String], Error> = await withCheckedContinuation { done in
    let pair = TranslationSession.Configuration(source: source, target: target)
    window.contentView = NSHostingView(rootView: Carrier(pair: pair) { session in
      do {
        let requests = texts.enumerated().map { TranslationSession.Request(sourceText: $0.element, clientIdentifier: String($0.offset)) }
        var out = texts.map { _ in "" }
        for response in try await session.translations(from: requests) {
          if let at = Int(response.clientIdentifier ?? ""), at >= 0, at < out.count { out[at] = response.targetText }
        }
        done.resume(returning: .success(out))
      } catch {
        done.resume(returning: .failure(error))
      }
    })
  }
  window.contentView = nil
  return try result.get()
}
#endif

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let ask = try? JSONDecoder().decode(Ask.self, from: input) else { fail("usage: translate < {\"source\": \"en\", \"targets\": [\"de\"], \"texts\": [\"...\"]}") }

var sourceCode = ask.source
if sourceCode == "auto" {
  let recognizer = NLLanguageRecognizer()
  recognizer.processString(ask.texts.joined(separator: "\n"))
  sourceCode = recognizer.dominantLanguage?.rawValue ?? "und"
}

var results: [String: [String: Any]] = [:]
var answered = false
#if canImport(Translation)
if #available(macOS 15.0, *) {
  // No Dock icon, no menu bar, and a window that is never on the screen.
  NSApplication.shared.setActivationPolicy(.prohibited)
  let window = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: 1, height: 1), styleMask: [.borderless], backing: .buffered, defer: false)
  window.orderBack(nil)
  let source = Locale.Language(identifier: sourceCode)
  let packs = Packs()
  for code in ask.targets where code != sourceCode {
    let target = Locale.Language(identifier: code)
    switch await packs.status(from: source, to: target) {
    case .unsupported:
      results[code] = ["status": "unsupported"]
    case .supported:
      results[code] = ["status": "missing"]
    case .installed:
      if ask.texts.isEmpty { results[code] = ["status": "ok", "texts": [String]()]; continue }
      do {
        results[code] = ["status": "ok", "texts": try await translate(ask.texts, from: source, to: target, in: window)]
      } catch {
        results[code] = ["status": "failed", "error": error.localizedDescription]
      }
    @unknown default:
      results[code] = ["status": "unsupported"]
    }
  }
  answered = true
}
#endif
if !answered {
  for code in ask.targets where code != sourceCode { results[code] = ["status": "old_mac"] }
}
let data = try JSONSerialization.data(withJSONObject: ["source": sourceCode, "results": results], options: [.sortedKeys])
FileHandle.standardOutput.write(data)
