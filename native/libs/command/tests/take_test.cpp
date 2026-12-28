#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <string>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/command/take.hpp"
#include "siann/hash/jcs.hpp"

// A take's document (architecture spec, "Proposal audition (A/B)", take
// audition; UI redesign 3.5 (b)): the take's clips unmuted, the overlapping
// clips of the track's other lanes muted, everything else as it is.

using siann::command::Command;
using siann::command::CommandError;
using siann::command::chooseTakeCommands;
using siann::command::prepare;
using siann::command::prepareTransaction;
using siann::command::takeDocument;
using siann::model::Document;

namespace {

Command cmd(const std::string& json) {
    return Command::fromJson(siann::json::parse(json));
}

std::string place(const std::string& clipId, const std::string& trackId, std::int64_t at, std::int64_t length, int lane,
                  const std::string& domain = "audio") {
    return R"({"op":"clip.place","clipId":")" + clipId + R"(","trackId":")" + trackId +
           R"(","mediaId":"med_1","position":{"domain":")" + domain + R"(","value":")" + std::to_string(at) +
           R"("},"sourceStart":"0","length":")" + std::to_string(length) + R"(","lane":)" + std::to_string(lane) + "}";
}

std::string mute(const std::string& clipId, bool muted) {
    return R"({"op":"clip.set_mute","clipId":")" + clipId + R"(","muted":)" + (muted ? "true" : "false") + "}";
}

// trk_v after a three-pass loop recording of [1000, 9000): pass 1 on lane 0 and
// pass 2 on lane 1 muted, pass 3 on lane 2 heard. An ordinary clip on lane 0
// before the loop and a muted one on lane 1 after it overlap nothing. trk_o is
// another track with a clip over the same range.
Document takes() {
    Document doc = Document::create("Song", 48'000);
    const std::string hash = "sha256:" + std::string(64, 'a');
    std::vector<Command> steps{
        cmd(R"({"op":"track.add","trackId":"trk_v","name":"Vocal","channels":2})"),
        cmd(R"({"op":"track.add","trackId":"trk_o","name":"Other","channels":2})"),
        cmd(R"({"op":"media.add","mediaId":"med_1","contentHash":")" + hash +
            R"(","format":"wav","channels":2,"sampleRate":48000,"frames":"48000"})"),
        cmd(place("clp_intro", "trk_v", 0, 500, 0)),
        cmd(place("clp_p1", "trk_v", 1'000, 8'000, 0)),
        cmd(place("clp_p2", "trk_v", 1'000, 8'000, 1)),
        cmd(place("clp_p3", "trk_v", 1'000, 8'000, 2)),
        cmd(place("clp_late", "trk_v", 20'000, 500, 1)),
        cmd(place("clp_o", "trk_o", 1'000, 8'000, 0)),
        cmd(mute("clp_p1", true)),
        cmd(mute("clp_p2", true)),
        cmd(mute("clp_late", true)),
    };
    return prepareTransaction(doc, steps).result;
}

std::vector<std::string> canonical(const std::vector<Command>& commands) {
    std::vector<std::string> out;
    for (const Command& command : commands) {
        out.push_back(siann::jcs::canonicalize(command.json));
    }
    return out;
}

std::string codeOf(const Document& doc, const std::string& trackId, std::uint8_t lane) {
    try {
        (void)takeDocument(doc, trackId, lane);
    } catch (const CommandError& error) {
        return error.code();
    }
    return "no error";
}

}  // namespace

TEST_CASE("A take's document unmutes the lane's take clips and mutes the overlapping clips of the other lanes",
          "[command][take]") {
    const Document doc = takes();

    const Document second = takeDocument(doc, "trk_v", 1);
    CHECK_FALSE(second.clip("clp_p2")->muted);
    CHECK(second.clip("clp_p3")->muted);
    CHECK(second.clip("clp_p1")->muted);     // was muted, stays
    CHECK(second.clip("clp_late")->muted);   // on the lane, overlaps nothing: left alone
    CHECK_FALSE(second.clip("clp_intro")->muted);
    CHECK_FALSE(second.clip("clp_o")->muted);  // another track
    // It is the document the choice would commit.
    const Document chosen = prepareTransaction(doc, {cmd(mute("clp_p2", false)), cmd(mute("clp_p3", true))}).result;
    CHECK(second.documentHash() == chosen.documentHash());
    CHECK(canonical(chooseTakeCommands(doc, "trk_v", 1)) ==
          canonical({cmd(mute("clp_p2", false)), cmd(mute("clp_p3", true))}));

    const Document first = takeDocument(doc, "trk_v", 0);
    CHECK_FALSE(first.clip("clp_p1")->muted);
    CHECK(first.clip("clp_p3")->muted);
    CHECK(first.clip("clp_p2")->muted);
    CHECK_FALSE(first.clip("clp_intro")->muted);  // lane 0's ordinary clip is not a take clip

    // The input document is untouched.
    CHECK(doc.documentHash() == takes().documentHash());
}

TEST_CASE("The take already chosen gives the document itself and no step", "[command][take]") {
    const Document doc = takes();
    CHECK(chooseTakeCommands(doc, "trk_v", 2).empty());
    CHECK(takeDocument(doc, "trk_v", 2).documentHash() == doc.documentHash());
}

TEST_CASE("A take cut in two by an overflow is two clips of one lane, both heard", "[command][take]") {
    Document doc = takes();
    doc = prepareTransaction(doc, {cmd(R"({"op":"clip.remove","clipId":"clp_p2"})"), cmd(place("clp_p2", "trk_v", 1'000, 3'000, 1)),
                                   cmd(mute("clp_p2", true)), cmd(place("clp_p2b", "trk_v", 5'000, 4'000, 1)),
                                   cmd(mute("clp_p2b", true))})
              .result;
    const Document second = takeDocument(doc, "trk_v", 1);
    CHECK_FALSE(second.clip("clp_p2")->muted);
    CHECK_FALSE(second.clip("clp_p2b")->muted);
    CHECK(second.clip("clp_p3")->muted);
    CHECK(canonical(chooseTakeCommands(doc, "trk_v", 1)) ==
          canonical({cmd(mute("clp_p2", false)), cmd(mute("clp_p2b", false)), cmd(mute("clp_p3", true))}));
}

TEST_CASE("An unknown track and a lane without a take clip are not_found", "[command][take]") {
    const Document doc = takes();
    CHECK(codeOf(doc, "trk_none", 0) == "not_found");
    CHECK(codeOf(doc, "trk_v", 7) == "not_found");   // no clip on the lane
    CHECK(codeOf(doc, "trk_o", 0) == "not_found");   // a clip, but no other lane overlaps it
    // A clip in the music domain is no take clip (the app draws no such take).
    Document music = prepare(doc, cmd(place("clp_m", "trk_o", 0, 4'000, 3, "music"))).result;
    CHECK(codeOf(music, "trk_o", 3) == "not_found");
    CHECK(codeOf(music, "trk_o", 0) == "not_found");
}
