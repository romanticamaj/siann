// MIDI takes in the session (m6b-midi-record; spec, "MIDI", MIDI recording): the
// manifest of kind midi is durable before the first event, the event file is read
// back with its torn tail trimmed and cut at its last position record, and the
// events commit as MIDI clips (session::midiClips) in the recording's one revision,
// after which the take's files move to trash/.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <limits>
#include <optional>
#include <random>
#include <set>
#include <string>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/media/midi_take_file.hpp"
#include "siann/media/wav_stream_writer.hpp"
#include "siann/model/entities.hpp"
#include "siann/session/takes.hpp"
#include "siann/time/tempo_map.hpp"

namespace fs = std::filesystem;
using siann::command::Command;
using siann::media::MidiTakeRecord;
using siann::media::MidiTakeRecordKind;
using siann::model::Document;
using siann::model::MidiEvent;
using siann::session::MidiTakeClip;
using siann::session::Session;
using siann::session::SessionError;
using siann::session::TakeKind;
using siann::session::TakeManifest;

namespace {

constexpr std::int64_t kRate = 48'000;
constexpr std::int64_t kOffset = 500;
// At 120 BPM and 48 kHz a tick is 12.5 samples: 25 samples are 2 ticks.
const siann::time::TempoMap kTempo = siann::time::TempoMap::constant(120'000);

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-midi-takes-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        fs::create_directories(path_);
    }
    ~TempDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    fs::path bundle() const { return path_ / "Song.siann"; }

private:
    fs::path path_;
};

void exec(Session& session, const std::string& json) {
    session.commit({Command::fromJson(siann::json::parse(json))}, "test", "t");
}

// An instrument track trk_keys and an audio track trk_vox.
Session makeSession(const fs::path& bundle) {
    Session s = Session::create(bundle, Document::create("Song", kRate), "test", "t0");
    exec(s, R"({"op":"track.add","trackId":"trk_keys","name":"Keys","channels":2,"kind":"instrument"})");
    exec(s, R"({"op":"track.add","trackId":"trk_vox","name":"Vox","channels":1})");
    return s;
}

TakeManifest midiManifest(const std::string& id, const std::string& track = "trk_keys") {
    TakeManifest m;
    m.takeId = id;
    m.trackId = track;
    m.kind = TakeKind::midi;
    m.channels = 0;
    m.sampleRate = kRate;
    m.recordOffset = kOffset;
    return m;
}

MidiTakeRecord ev(std::int64_t stamp, std::uint8_t status, std::uint8_t key, std::uint8_t velocity = 100) {
    return MidiTakeRecord{MidiTakeRecordKind::event, status, key, velocity, stamp};
}

MidiTakeRecord pos(std::int64_t stamp) {
    return MidiTakeRecord{MidiTakeRecordKind::position, 0, 0, 0, stamp};
}

std::int64_t tick(std::int64_t sample) {
    return kTempo.toMusic(siann::time::AudioTime{sample}, kRate).ticks;
}

// A MIDI take as the recorder leaves it: the manifest, its start, the event file.
void recordMidi(Session& session, const std::string& id, std::int64_t start, const std::vector<MidiTakeRecord>& records,
                std::optional<siann::session::TakeLoop> loop = std::nullopt) {
    TakeManifest m = midiManifest(id);
    m.loop = loop;
    const fs::path events = siann::session::beginTake(session, m);
    CHECK(events == siann::session::takeEventsPath(session.bundlePath(), id));
    siann::media::createMidiTakeFile(events);
    siann::session::markTakeStart(session.bundlePath(), id, start);
    siann::media::appendMidiTakeRecords(events, records);
}

void recordAudio(Session& session, const std::string& id, std::int64_t start, int frames) {
    TakeManifest m;
    m.takeId = id;
    m.trackId = "trk_vox";
    m.channels = 1;
    m.sampleRate = kRate;
    m.recordOffset = 128;
    const fs::path audio = siann::session::beginTake(session, m);
    siann::session::markTakeStart(session.bundlePath(), id, start);
    siann::media::WavStreamWriter writer(audio, 1, kRate);
    std::vector<float> data(static_cast<std::size_t>(frames), 0.25f);
    float* p[1] = {data.data()};
    writer.append(siann::host::AudioBufferView{p, 1, frames}, frames);
    writer.close();
}

std::string errorCode(const std::function<void()>& fn) {
    try {
        fn();
    } catch (const SessionError& error) {
        return error.code();
    }
    return "no error";
}

std::vector<MidiEvent> notes(std::initializer_list<MidiEvent> list) {
    return std::vector<MidiEvent>(list);
}

}  // namespace

TEST_CASE("a MIDI take's manifest has kind midi and is durable before its first event", "[takes][midi]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    const fs::path events = siann::session::beginTake(session, midiManifest("take_m"));
    CHECK(events.filename() == "take_m.midi");
    CHECK(events.parent_path() == dir.bundle() / "media" / "recording");
    const TakeManifest read =
        siann::session::readTakeManifest(siann::session::takeManifestPath(dir.bundle(), "take_m"));
    CHECK(read.kind == TakeKind::midi);
    CHECK(read.channels == 0);
    CHECK(read.recordOffset == kOffset);
    CHECK_FALSE(read.startPosition.has_value());
    const std::string json = [&] {
        std::ifstream in(siann::session::takeManifestPath(dir.bundle(), "take_m"), std::ios::binary);
        return std::string(std::istreambuf_iterator<char>(in), {});
    }();
    CHECK(json.find(R"("kind":"midi")") != std::string::npos);

    const std::vector<TakeManifest> pending = siann::session::pendingTakes(dir.bundle());
    REQUIRE(pending.size() == 1);
    CHECK(pending[0].kind == TakeKind::midi);
    CHECK(siann::session::takeKindName(TakeKind::midi) == "midi");
    CHECK(siann::session::takeKindName(TakeKind::audio) == "audio");
}

TEST_CASE("an audio manifest without kind still reads as audio", "[takes][midi]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    const fs::path file = siann::session::takeManifestPath(dir.bundle(), "take_old");
    fs::create_directories(file.parent_path());
    std::ofstream(file, std::ios::binary)
        << R"({"channels":1,"recordOffset":"0","sampleRate":48000,"schema":"siann.take_manifest.v1","takeId":"take_old","trackId":"trk_vox"})";
    CHECK(siann::session::readTakeManifest(file).kind == TakeKind::audio);
}

TEST_CASE("a MIDI take goes on an instrument track, an audio take on an audio track, and its id has 40 characters at most",
          "[takes][midi]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    CHECK(errorCode([&] { siann::session::beginTake(session, midiManifest("take_a", "trk_vox")); }) == "invalid_take");
    TakeManifest audio;
    audio.takeId = "take_b";
    audio.trackId = "trk_keys";
    audio.sampleRate = kRate;
    CHECK(errorCode([&] { siann::session::beginTake(session, audio); }) == "invalid_take");
    CHECK(errorCode([&] { siann::session::beginTake(session, midiManifest(std::string(41, 'a'))); }) == "invalid_take");
    CHECK(errorCode([&] { siann::session::beginTake(session, midiManifest(std::string(40, 'a'))); }) == "no error");
}

TEST_CASE("midiClips: one clip from tick(R) to tick(end), events relative, a note-off at the end for a sounding note",
          "[takes][midi][clips]") {
    TakeManifest m = midiManifest("take_c");
    const std::int64_t r = 4'800;  // 384 ticks
    m.startPosition = r + kOffset;
    const std::vector<MidiTakeRecord> events{
        ev(r + kOffset + 25, 0x90, 60),        // note on, 2 ticks in
        ev(r + kOffset + 50, 0x80, 60, 0),     // its note-off
        ev(r + kOffset + 100, 0x91, 62),       // held to the end
        ev(r + kOffset + 125, 0xB0, 7, 90),    // a controller passes
    };
    const std::int64_t end = r + kOffset + 1'000;
    const std::vector<MidiTakeClip> clips = siann::session::midiClips(m, events, end, kTempo);
    REQUIRE(clips.size() == 1);
    const MidiTakeClip& clip = clips[0];
    CHECK(clip.clipId == "mclp_take_c");
    CHECK(clip.position == tick(r));
    CHECK(clip.position == 384);
    CHECK(clip.length == tick(r + 1'000) - tick(r));
    CHECK(clip.length == 80);
    CHECK(clip.lane == 0);
    CHECK_FALSE(clip.muted);
    CHECK(clip.events == notes({{2, 0x90, 60, 100}, {4, 0x80, 60, 0}, {8, 0x91, 62, 100}, {10, 0xB0, 7, 90},
                                 {80, 0x81, 62, 0x40}}));
}

TEST_CASE("midiClips: an orphan note-off is dropped and a note-on of velocity 0 is a note-off",
          "[takes][midi][clips]") {
    TakeManifest m = midiManifest("take_o");
    m.startPosition = kOffset;
    const std::vector<MidiTakeRecord> events{
        ev(kOffset + 25, 0x80, 50, 0),   // its note-on fell before the start
        ev(kOffset + 25, 0x90, 51, 0),   // velocity 0 with no sounding key: dropped too
        ev(kOffset + 50, 0x90, 60),
        ev(kOffset + 75, 0x90, 60, 0),   // ends 60
        ev(kOffset + 100, 0x90, 61),
        ev(kOffset + 125, 0xB0, 123, 0), // all notes off on channel 1 ends 61
        ev(kOffset + 150, 0x80, 61, 0),  // orphan now
    };
    const std::vector<MidiTakeClip> clips = siann::session::midiClips(m, events, kOffset + 250, kTempo);
    REQUIRE(clips.size() == 1);
    CHECK(clips[0].events == notes({{4, 0x90, 60, 100}, {6, 0x90, 60, 0}, {8, 0x90, 61, 100}, {10, 0xB0, 123, 0}}));
    CHECK(clips[0].length == 20);
}

TEST_CASE("midiClips: no event or a range shorter than one tick is no clip", "[takes][midi][clips]") {
    TakeManifest m = midiManifest("take_e");
    m.startPosition = kOffset;
    CHECK(siann::session::midiClips(m, {}, kOffset + 4'800, kTempo).empty());
    CHECK(siann::session::midiClips(m, std::vector<MidiTakeRecord>{ev(kOffset + 2, 0x90, 60)}, kOffset + 5, kTempo).empty());
}

TEST_CASE("midiClips: more than 65,536 events are consecutive clips, each valid", "[takes][midi][clips]") {
    TakeManifest m = midiManifest("take_big");
    m.startPosition = kOffset;
    std::vector<MidiTakeRecord> events;
    // 40,000 notes of 2 ticks each, back to back: 80,000 events.
    for (std::int64_t i = 0; i < 40'000; ++i) {
        events.push_back(ev(kOffset + i * 50, 0x90, static_cast<std::uint8_t>(i % 128)));
        events.push_back(ev(kOffset + i * 50 + 25, 0x80, static_cast<std::uint8_t>(i % 128), 0));
    }
    const std::int64_t end = kOffset + 40'000 * 50 + 100;
    const std::vector<MidiTakeClip> clips = siann::session::midiClips(m, events, end, kTempo);
    REQUIRE(clips.size() == 2);
    CHECK(clips[0].clipId == "mclp_take_big");
    CHECK(clips[1].clipId == "mclp_take_big_p2");
    CHECK(clips[0].position == 0);
    CHECK(clips[1].position == clips[0].position + clips[0].length);  // consecutive
    CHECK(clips[1].position + clips[1].length == tick(end - kOffset));
    std::size_t total = 0;
    for (const MidiTakeClip& clip : clips) {
        INFO(clip.clipId);
        CHECK(clip.events.size() <= siann::model::kMaxMidiClipEvents);
        CHECK(std::is_sorted(clip.events.begin(), clip.events.end(),
                             [](const MidiEvent& a, const MidiEvent& b) { return a.tick < b.tick; }));
        CHECK(clip.events.back().tick <= clip.length);
        siann::model::MidiClip model;
        model.id = clip.clipId;
        model.trackId = "trk_keys";
        model.position = siann::time::MusicTime{clip.position};
        model.length = clip.length;
        model.events = clip.events;
        CHECK(siann::model::midiClipFault(model).empty());
        total += clip.events.size();
    }
    CHECK(total == 80'000);  // the cut falls between two notes: nothing added or dropped
}

TEST_CASE("midiClips: a note held over a cut ends there and its later note-off is dropped", "[takes][midi][clips]") {
    TakeManifest m = midiManifest("take_held");
    m.startPosition = kOffset;
    std::vector<MidiTakeRecord> events{ev(kOffset, 0x90, 127)};  // held over the cut
    for (std::int64_t i = 0; i < 70'000; ++i) {
        events.push_back(ev(kOffset + 25 + i * 25, 0xB0, 1, static_cast<std::uint8_t>(i % 128)));
    }
    events.push_back(ev(kOffset + 25 + 70'000 * 25, 0x80, 127, 0));
    const std::int64_t end = kOffset + 25 + 70'001 * 25;
    const std::vector<MidiTakeClip> clips = siann::session::midiClips(m, events, end, kTempo);
    REQUIRE(clips.size() == 2);
    const MidiEvent last = clips[0].events.back();
    CHECK(last == MidiEvent{clips[0].length, 0x80, 127, 0x40});  // ended at the cut
    CHECK(clips[0].events.size() <= siann::model::kMaxMidiClipEvents);
    CHECK(std::none_of(clips[1].events.begin(), clips[1].events.end(),
                       [](const MidiEvent& e) { return (e.status & 0xF0) == 0x80; }));  // its note-off dropped
}

TEST_CASE("midiClips: a loop recording is one clip per pass on its lane, the heard pass unmuted, a note over a wrap ended",
          "[takes][midi][clips][loop]") {
    // Locators [4800, 9600): 384 to 768 ticks. R = 6000.
    TakeManifest m = midiManifest("take_loop");
    m.loop = siann::session::TakeLoop{4'800, 9'600, 1};
    const std::int64_t r = 6'000;
    m.startPosition = r + kOffset;
    const std::int64_t length = 4'800;
    const auto at = [&](int pass, std::int64_t position) {
        // pass 1 runs [R, right); pass n's stamps run on by n - 1 ranges past the wrap.
        return position + (pass - 1) * length + kOffset;
    };
    const std::vector<MidiTakeRecord> events{
        ev(at(1, 7'000), 0x90, 60),
        ev(at(1, 9'500), 0x90, 61),  // held over the wrap
        ev(at(2, 5'000), 0x80, 61, 0),  // orphan in pass 2: dropped
        ev(at(2, 5'000), 0x80, 60, 0),  // 60's note-on was in pass 1: dropped too
        // pass 3 holds no event
        ev(at(4, 5'000), 0x92, 70),
    };
    const std::int64_t end = at(4, 6'000);  // pass 4 ends early
    const std::vector<MidiTakeClip> clips = siann::session::midiClips(m, events, end, kTempo);
    REQUIRE(clips.size() == 4);
    CHECK(clips[0].clipId == "mclp_take_loop");
    CHECK(clips[1].clipId == "mclp_take_loop_2");
    CHECK(clips[2].clipId == "mclp_take_loop_3");
    CHECK(clips[3].clipId == "mclp_take_loop_4");
    CHECK(clips[0].position == tick(r));
    CHECK(clips[0].length == tick(9'600) - tick(r));
    for (std::size_t i = 1; i < clips.size(); ++i) {
        INFO(i);
        CHECK(clips[i].position == tick(4'800));
        CHECK(clips[i].lane == static_cast<int>(i));
        CHECK(clips[i].pass == static_cast<std::int64_t>(i) + 1);
    }
    CHECK(clips[1].length == tick(9'600) - tick(4'800));
    CHECK(clips[2].events.empty());  // a pass without events still has its clip
    CHECK(clips[3].length == tick(6'000) - tick(4'800));
    // The last complete pass is heard.
    CHECK(clips[0].muted);
    CHECK(clips[1].muted);
    CHECK_FALSE(clips[2].muted);
    CHECK(clips[3].muted);
    // Pass 1: 60 and 61 held to its end.
    CHECK(clips[0].events == notes({{tick(7'000) - tick(r), 0x90, 60, 100},
                                     {tick(9'500) - tick(r), 0x90, 61, 100},
                                     {clips[0].length, 0x80, 60, 0x40},
                                     {clips[0].length, 0x80, 61, 0x40}}));
    CHECK(clips[1].events.empty());
    CHECK(clips[3].events == notes({{tick(5'000) - tick(4'800), 0x92, 70, 100}, {clips[3].length, 0x82, 70, 0x40}}));
}

// The manifest and the end stamp are read from files (a recovery after a crash):
// hostile values are invalid_take before any arithmetic or any pass is cut.
TEST_CASE("midiClips: a position, an offset, an end or a sample rate out of range is invalid_take",
          "[takes][midi][clips][hostile]") {
    constexpr std::int64_t kHuge = std::numeric_limits<std::int64_t>::max();
    constexpr std::int64_t kLeast = std::numeric_limits<std::int64_t>::min();
    constexpr std::int64_t kTimeline = std::int64_t{1} << 42;
    const std::vector<MidiTakeRecord> events{ev(kOffset + 25, 0x90, 60)};
    const auto code = [&](const TakeManifest& m, std::int64_t end) {
        return errorCode([&] { siann::session::midiClips(m, events, end, kTempo); });
    };
    TakeManifest m = midiManifest("take_bad");
    m.startPosition = kOffset;
    CHECK(code(m, kOffset + 4'800) == "no error");
    for (const std::int64_t end : {kHuge, kLeast, kTimeline + 1, kOffset + kTimeline + 1}) {
        INFO("end " << end);
        CHECK(code(m, end) == "invalid_take");
    }
    for (const std::int64_t value : {kHuge, kLeast, kTimeline + 1, -kTimeline - 1}) {
        INFO("value " << value);
        TakeManifest start = m;
        start.startPosition = value;
        CHECK(code(start, kOffset + 4'800) == "invalid_take");
        TakeManifest offset = m;
        offset.recordOffset = value;
        CHECK(code(offset, kOffset + 4'800) == "invalid_take");
    }
    for (const std::int64_t rate : {std::int64_t{0}, std::int64_t{1}, std::int64_t{-48'000}, kHuge}) {
        INFO("rate " << rate);
        TakeManifest bad = m;
        bad.sampleRate = rate;
        CHECK(code(bad, kOffset + 4'800) == "invalid_take");
    }
    // The same check without the events, as prepareTake runs it.
    CHECK(errorCode([&] { siann::session::checkMidiTake(m, kHuge); }) == "invalid_take");
    CHECK(errorCode([&] { siann::session::checkMidiTake(m, kOffset + 4'800); }) == "no error");
    CHECK(errorCode([&] { siann::session::checkMidiTake(midiManifest("take_none"), kHuge); }) == "no error");
}

TEST_CASE("midiClips: a stamp outside the take is left out, whatever its value", "[takes][midi][clips][hostile]") {
    TakeManifest m = midiManifest("take_st");
    m.startPosition = kOffset;
    const std::vector<MidiTakeRecord> events{
        ev(std::numeric_limits<std::int64_t>::min(), 0x90, 1), ev(std::numeric_limits<std::int64_t>::min() + 1, 0x90, 2),
        ev(kOffset + 25, 0x90, 60),                            ev(std::numeric_limits<std::int64_t>::max(), 0x90, 3),
        ev(std::numeric_limits<std::int64_t>::max() - kOffset + 1, 0x90, 4)};
    const std::vector<MidiTakeClip> clips = siann::session::midiClips(m, events, kOffset + 4'800, kTempo);
    REQUIRE(clips.size() == 1);
    CHECK(clips[0].events == notes({{2, 0x90, 60, 100}, {384, 0x80, 60, 0x40}}));
}

TEST_CASE("midiClips: a loop out of range or of too many passes is invalid_take, and never cut",
          "[takes][midi][clips][hostile][loop]") {
    constexpr std::int64_t kHuge = std::numeric_limits<std::int64_t>::max();
    constexpr std::int64_t kTimeline = std::int64_t{1} << 42;
    constexpr std::int64_t kPasses = siann::session::kMaxMidiTakePasses;
    const std::vector<MidiTakeRecord> events{ev(kOffset + 5, 0x90, 60)};
    const auto code = [&](siann::session::TakeLoop loop, std::int64_t start, std::int64_t end) {
        TakeManifest m = midiManifest("take_lp");
        m.startPosition = start;
        m.loop = loop;
        return errorCode([&] { siann::session::midiClips(m, events, end, kTempo); });
    };
    // A loop of one frame and an end 2^40 frames on: 2^40 passes.
    CHECK(code({0, 1, 1}, kOffset, kOffset + (std::int64_t{1} << 40)) == "invalid_take");
    // What the manifest reader refuses, and what it lets through.
    CHECK(code({0, 0, 1}, kOffset, kOffset + 100) == "invalid_take");
    CHECK(code({10, 5, 1}, kOffset, kOffset + 100) == "invalid_take");
    CHECK(code({-5, 5, 1}, kOffset, kOffset + 100) == "invalid_take");
    CHECK(code({0, 100, 0}, kOffset, kOffset + 100) == "invalid_take");
    CHECK(code({0, kHuge, 1}, kOffset, kOffset + 100) == "invalid_take");
    CHECK(code({0, kTimeline + 1, 1}, kOffset, kOffset + 100) == "invalid_take");
    CHECK(code({0, 100, kHuge}, kOffset, kOffset + 100) == "invalid_take");  // (pass - 2) * length
    CHECK(code({0, kTimeline, kPasses}, kOffset, kOffset + 100) == "invalid_take");  // an unwrapped start past 2^42
    CHECK(code({0, 100, kPasses + 1}, kOffset, kOffset + 100) == "invalid_take");

    // The most passes a take has: 65,536 of 25 frames (2 ticks) each, a clip per pass.
    TakeManifest m = midiManifest("take_most");
    m.startPosition = kOffset;
    m.loop = siann::session::TakeLoop{0, 25, 1};
    const std::vector<MidiTakeClip> clips = siann::session::midiClips(m, events, kOffset + 25 * kPasses, kTempo);
    REQUIRE(clips.size() == static_cast<std::size_t>(kPasses));
    CHECK(clips.back().pass == kPasses);
    CHECK(clips.back().clipId == "mclp_take_most_" + std::to_string(kPasses));
    CHECK(errorCode([&] { siann::session::midiClips(m, events, kOffset + 25 * kPasses + 1, kTempo); }) == "invalid_take");
    // The passes before the take count too: a start before left, in a pass 2.
    m.loop = siann::session::TakeLoop{25, 50, 2};
    CHECK(errorCode([&] { siann::session::midiClips(m, events, kOffset + 50 + 25 * (kPasses - 1), kTempo); }) ==
          "invalid_take");
}

TEST_CASE("a MIDI take file whose last position record is hostile is invalid_take and stays pending for a reject",
          "[takes][midi][recovery][hostile]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    recordMidi(session, "take_far", kOffset,
               {ev(kOffset + 25, 0x90, 60), pos(std::numeric_limits<std::int64_t>::max())});
    CHECK(errorCode([&] { siann::session::prepareTake(dir.bundle(), "take_far"); }) == "invalid_take");
    // A loop of one frame and an end an hour on: 172,800,000 passes.
    recordMidi(session, "take_spin", kOffset, {ev(kOffset + 25, 0x90, 60), pos(kOffset + 3'600 * kRate)},
               siann::session::TakeLoop{0, 1, 1});
    CHECK(errorCode([&] { siann::session::prepareTake(dir.bundle(), "take_spin"); }) == "invalid_take");
    CHECK(errorCode([&] { siann::session::commitTake(session, "take_spin", "test", "t1"); }) == "invalid_take");
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 2);
    const std::size_t revisions = session.history().revisions().size();
    siann::session::discardTake(session, "take_far");
    siann::session::discardTake(session, "take_spin");
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
    CHECK(session.history().revisions().size() == revisions);
}

TEST_CASE("a MIDI take commits its clips in one revision that one undo removes, and its files go to trash",
          "[takes][midi][commit]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    recordMidi(session, "take_k", kOffset + 4'800,
               {ev(kOffset + 4'825, 0x90, 60), ev(kOffset + 4'850, 0x80, 60, 0), pos(kOffset + 9'600)});
    const std::size_t before = session.history().revisions().size();
    const auto* revision = &siann::session::commitTake(session, "take_k", "test", "t2");
    CHECK(session.history().revisions().size() == before + 1);
    const siann::model::MidiClip* clip = revision->document.midiClip("mclp_take_k");
    REQUIRE(clip != nullptr);
    CHECK(clip->trackId == "trk_keys");
    CHECK(clip->position.ticks == 384);
    CHECK(clip->length == 384);
    CHECK(clip->events == notes({{2, 0x90, 60, 100}, {4, 0x80, 60, 0}}));
    CHECK(revision->document.media("med_take_k") == nullptr);  // no media entity
    // The files moved to trash/ once the revision was journaled; none is deleted.
    CHECK(fs::exists(dir.bundle() / "trash" / "take_k.midi"));
    CHECK(fs::exists(dir.bundle() / "trash" / "take_k.json"));
    CHECK_FALSE(fs::exists(siann::session::takeEventsPath(dir.bundle(), "take_k")));
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
    CHECK(siann::session::revisionOfTake(session, "take_k") == revision);
    // Accepted again: the same revision, nothing committed.
    CHECK(&siann::session::commitTake(session, "take_k", "test", "t3") == revision);
    CHECK(session.history().revisions().size() == before + 1);

    session.undo("test", "t4");
    CHECK(session.history().head().document.midiClip("mclp_take_k") == nullptr);
    CHECK(fs::exists(dir.bundle() / "trash" / "take_k.midi"));  // undo touches no file
}

TEST_CASE("a rejected MIDI take moves to trash", "[takes][midi][recovery]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    recordMidi(session, "take_r", kOffset, {ev(kOffset + 25, 0x90, 60), pos(kOffset + 4'800)});
    siann::session::discardTake(session, "take_r");
    CHECK(fs::exists(dir.bundle() / "trash" / "take_r.midi"));
    CHECK(fs::exists(dir.bundle() / "trash" / "take_r.json"));
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
    siann::session::discardTake(session, "take_r");  // a repeat finds nothing left to move
}

TEST_CASE("a killed MIDI take is recovered up to its last position record, its torn tail trimmed",
          "[takes][midi][recovery]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    recordMidi(session, "take_kill", kOffset,
               {ev(kOffset + 25, 0x90, 60), pos(kOffset + 2'400), ev(kOffset + 2'500, 0x90, 62), pos(kOffset + 4'800),
                ev(kOffset + 4'900, 0x90, 64)});  // after the last flushed position: lost
    {
        std::ofstream torn(siann::session::takeEventsPath(dir.bundle(), "take_kill"), std::ios::binary | std::ios::app);
        torn.write("\x01\x90", 2);  // the kill fell inside a record
    }
    const std::vector<TakeManifest> pending = siann::session::pendingTakes(dir.bundle());
    REQUIRE(pending.size() == 1);
    CHECK(pending[0].kind == TakeKind::midi);
    const siann::session::PreparedTake prepared = siann::session::prepareTake(dir.bundle(), "take_kill");
    CHECK(prepared.midiEnd == kOffset + 4'800);
    const auto* revision = &siann::session::commitPrepared(session, {prepared}, {}, "test", "t2");
    const siann::model::MidiClip* clip = revision->document.midiClip("mclp_take_kill");
    REQUIRE(clip != nullptr);
    CHECK(clip->length == 384);
    CHECK(clip->events == notes({{2, 0x90, 60, 100}, {200, 0x90, 62, 100}, {384, 0x80, 60, 0x40}, {384, 0x80, 62, 0x40}}));
}

TEST_CASE("a MIDI take without a position record or without an event has nothing to commit", "[takes][midi][recovery]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    recordMidi(session, "take_np", kOffset, {ev(kOffset + 25, 0x90, 60)});
    CHECK(errorCode([&] { siann::session::prepareTake(dir.bundle(), "take_np"); }) == "take_has_no_audio");
    recordMidi(session, "take_ne", kOffset, {pos(kOffset + 4'800)});
    CHECK(errorCode([&] { siann::session::prepareTake(dir.bundle(), "take_ne"); }) == "take_has_no_audio");
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 2);  // still pending, for a reject
}

TEST_CASE("audio and MIDI takes of one recording are one revision; a MIDI take shorter than a tick goes to trash",
          "[takes][midi][commit]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    recordAudio(session, "take_a", 10'000, 4'800);
    recordMidi(session, "take_m", kOffset + 4'800, {ev(kOffset + 4'825, 0x90, 60), pos(kOffset + 9'600)});
    recordMidi(session, "take_s", kOffset + 4'800, {ev(kOffset + 4'801, 0x90, 60), pos(kOffset + 4'805)});
    const std::size_t before = session.history().revisions().size();
    const auto* revision = &siann::session::commitTakes(session, {"take_a", "take_m", "take_s"}, "test", "t2");
    CHECK(session.history().revisions().size() == before + 1);
    CHECK(revision->document.clip("clp_take_a") != nullptr);
    CHECK(revision->document.midiClip("mclp_take_m") != nullptr);
    CHECK(revision->document.midiClip("mclp_take_s") == nullptr);
    CHECK(fs::exists(dir.bundle() / "trash" / "take_s.midi"));
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
    session.undo("test", "t3");
    CHECK(session.history().head().document.clip("clp_take_a") == nullptr);
    CHECK(session.history().head().document.midiClip("mclp_take_m") == nullptr);
}

TEST_CASE("a loop MIDI take commits a clip per pass with lanes and mutes", "[takes][midi][commit][loop]") {
    TempDir dir;
    Session session = makeSession(dir.bundle());
    // Locators [4800, 9600), R = 4800: three passes, the third short.
    recordMidi(session, "take_l", kOffset + 4'800,
               {ev(kOffset + 5'000, 0x90, 60), ev(kOffset + 5'025, 0x80, 60, 0), pos(kOffset + 4'800 + 2 * 4'800 + 1'200)},
               siann::session::TakeLoop{4'800, 9'600, 1});
    const auto* revision = &siann::session::commitTake(session, "take_l", "test", "t2");
    const Document& doc = revision->document;
    REQUIRE(doc.midiClip("mclp_take_l") != nullptr);
    REQUIRE(doc.midiClip("mclp_take_l_2") != nullptr);
    REQUIRE(doc.midiClip("mclp_take_l_3") != nullptr);
    CHECK(doc.midiClip("mclp_take_l")->lane == 0);
    CHECK(doc.midiClip("mclp_take_l_2")->lane == 1);
    CHECK(doc.midiClip("mclp_take_l_3")->lane == 2);
    CHECK(doc.midiClip("mclp_take_l")->muted);
    CHECK_FALSE(doc.midiClip("mclp_take_l_2")->muted);  // the last complete pass
    CHECK(doc.midiClip("mclp_take_l_3")->muted);
    CHECK(doc.midiClip("mclp_take_l_2")->events.empty());
    CHECK(siann::session::revisionOfTake(session, "take_l") == revision);
}
