// Recording through the protocol (m5b-engine-record, Protocol v0 items 22 and 27):
// engine.select_device's inputId, record.arm, transport.record and
// record.recover_take through the RecordPort, record.changed, pendingTakes in
// the auth reply and session.sync, the capabilities and the published revision
// of a commit the engine host made itself. The server side only, on a fake port;
// the engine host's port is tested in apps/engine/tests.

#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <future>
#include <optional>
#include <set>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/media/peaks.hpp"
#include "siann/media/wav_file_reader.hpp"
#include "siann/media/wav_stream_writer.hpp"
#include "siann/protocol/record_port.hpp"
#include "siann/protocol/transport_port.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/takes.hpp"
#include "support/failing_audition_port.hpp"
#include "support/protocol_fixture.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::ConnectionId;
using protocol::RecordState;
using protocol::RecordTakeState;
using protocol::ServerOptions;
using protocol::TransportPortError;
using protocol::TransportState;

namespace {

// A transport and record port in one, as the engine host is. Refusals and the
// record state are set by the test. A recording's end commits at once, or, with
// `holdCommit`, when the test calls commitRecording(), as the host's tick does once
// its worker has prepared the takes. Recovered takes are real ones (writeTakes).
class FakeRecorder final : public protocol::TransportPort, public protocol::RecordPort {
public:
    FakeRecorder(session::Session& served, std::vector<protocol::PendingTake> listed)
        : session(&served), pending(std::move(listed)) {}

    TransportState play() override { return state(); }
    TransportState stop() override {
        if (recordState_.recording) {
            endRecording();
        }
        playing = false;
        return state();
    }
    TransportState locate(std::int64_t) override { return state(); }
    TransportState setCycle(bool) override { return state(); }
    TransportState setClick(bool, std::optional<std::int32_t>) override { return state(); }
    protocol::EngineStatus status() const override {
        protocol::EngineStatus out;
        out.device = protocol::DeviceInfo{"fake", 48'000, 256, 256, 256};
        out.playing = playing;
        out.recording = recordState_.recording;
        out.armed = recordState_.armed;
        out.monitorRoundTripFrames = roundTrip;
        return out;
    }
    bool monitoringAvailable() const override { return monitoring; }
    std::vector<protocol::DeviceDescription> devices() const override {
        protocol::DeviceDescription fake{"fake", "fake", "fake", false, true};
        fake.inputChannels = 2;
        fake.outputChannels = 2;
        protocol::DeviceDescription unknown{"Windows Audio/Speakers", "Windows Audio", "Speakers", true, false};
        return {fake, unknown};
    }
    protocol::DeviceInfo selectDevice(const std::string& id) override { return selectDeviceWithInput(id, std::nullopt); }
    protocol::DeviceInfo selectDeviceWithInput(const std::string& id, const std::optional<std::string>& inputId) override {
        selections.emplace_back(id, inputId);
        if (inputId && *inputId != "fake") {
            throw TransportPortError("not_found", "no input " + *inputId);
        }
        protocol::DeviceInfo device{id, 48'000, 256, 256, 256};
        if (inputId) {
            device.input = protocol::InputInfo{*inputId, 2, 256};
        }
        return device;
    }

    RecordState arm(const std::string& trackId, bool armed) override {
        ++calls;
        refuseIfAsked();
        auto& list = recordState_.armed;
        list.erase(std::remove(list.begin(), list.end(), trackId), list.end());
        if (armed) {
            list.push_back(trackId);
            std::sort(list.begin(), list.end());
        }
        return recordState_;
    }
    TransportState record(bool enabled) override {
        ++calls;
        refuseIfAsked();
        if (enabled && recordState_.committing) {
            throw TransportPortError("invalid_state", "the last recording is being committed");
        }
        if (enabled && !recordState_.recording) {
            recordState_.recording = true;
            recordState_.takes.clear();
            for (const std::string& trackId : recordState_.armed) {
                recordState_.takes.push_back(RecordTakeState{"take_" + trackId, trackId, std::nullopt, 0, {}, 0});
            }
            playing = true;
        } else if (!enabled && recordState_.recording) {
            endRecording();
        }
        return state();
    }
    RecordState recordState() const override { return recordState_; }
    std::vector<protocol::PendingTake> pendingTakes() const override { return pending; }
    void discardPending(const std::string& takeId) override {
        ++calls;
        refuseIfAsked();
        session::discardTake(*session, takeId);
        forget(takeId);
    }
    const command::Revision* checkRecover(const std::string& takeId,
                                          const std::optional<std::string>& trackId) override {
        ++calls;
        recoverTrackIds.push_back(trackId);
        refuseIfAsked();
        return session::revisionOfTake(*session, takeId);
    }
    const command::Revision& commitRecovered(const session::PreparedTake& take,
                                             const std::optional<std::string>& trackId, std::string actor,
                                             std::string time) override {
        ++calls;
        session::TakePlacement placement;
        placement.trackId = trackId;
        const command::Revision* revision =
            &session::commitPrepared(*session, {take}, placement, std::move(actor), std::move(time));
        forget(take.manifest.takeId);
        return *revision;
    }

    // Ends the recording as the host does: the takes' ends, then the commit.
    void endRecording() {
        recordState_.recording = false;
        recordState_.committing = true;
        session->setHeadGuard([this](const command::Revision& next) {
            for (const RecordTakeState& take : recordState_.takes) {
                if (next.document.track(take.trackId) == nullptr) {
                    throw command::CommandError("track_recording", "track " + take.trackId + " is being recorded");
                }
            }
        });
        if (!holdCommit) {
            commitRecording();
        }
        for (RecordTakeState& take : recordState_.takes) {
            if (!take.endedBy) {  // a take an overflow ended keeps its own
                take.endedBy = endedBy;
                take.overflows = overflows;
            }
        }
    }

    void commitRecording() {
        session->setHeadGuard({});
        const std::string trackId = "trk_take" + std::to_string(++recordings);
        session->commit({command::Command::fromJson(json::parse(R"({"op":"track.add","trackId":")" + trackId +
                                                                R"(","name":"Take","channels":1})"))},
                        "siann-engine", "t");
        recordState_.committing = false;
    }

    session::Session* session;
    RecordState recordState_;
    std::vector<protocol::PendingTake> pending;
    bool holdCommit = false;
    std::vector<std::pair<std::string, std::optional<std::string>>> selections;
    std::optional<std::string> refusal;
    std::string endedBy = "stop";
    std::uint64_t overflows = 0;
    bool playing = false;
    int calls = 0;
    std::optional<std::int64_t> roundTrip;  // engine.status' monitorRoundTripFrames
    bool monitoring = true;                 // features.monitoring
    std::vector<std::optional<std::string>> recoverTrackIds;  // each checkRecover's trackId
    int recordings = 0;

private:
    void forget(const std::string& takeId) {
        std::erase_if(pending, [&](const protocol::PendingTake& one) { return one.takeId == takeId; });
    }
    TransportState state() const {
        TransportState out{playing, 0, false, {}};
        out.recording = recordState_.recording;
        out.armed = recordState_.armed;
        return out;
    }
    void refuseIfAsked() const {
        if (refusal) {
            throw TransportPortError(*refusal, "the port refused");
        }
    }
};

// Takes a crash left behind, on a track trk_1 made first: the files as a recorder
// closes them, 1,000 frames each, and what the host lists of them.
std::vector<protocol::PendingTake> writeTakes(session::Session& session, const std::vector<std::string>& takeIds) {
    if (takeIds.empty()) {
        return {};
    }
    session.commit({command::Command::fromJson(trackAdd("trk_1"))}, "tester", "t");
    std::vector<protocol::PendingTake> out;
    float level = 0.1f;
    for (const std::string& takeId : takeIds) {
        session::TakeManifest manifest;
        manifest.takeId = takeId;
        manifest.trackId = "trk_1";
        const std::filesystem::path audio = session::beginTake(session, manifest);
        session::markTakeStart(session.bundlePath(), takeId, 4'800);
        media::WavStreamWriter writer(audio, 1, 48'000);
        std::vector<float> samples(1'000, level);  // each take its own content
        level += 0.1f;
        float* planes[1] = {samples.data()};
        writer.append(host::AudioBufferView{planes, 1, 1'000}, 1'000);
        writer.close();
        protocol::PendingTake one;
        one.takeId = takeId;
        one.trackId = "trk_1";
        one.sampleRate = 48'000;
        one.startFrame = 4'800;
        one.endedBy = "device";
        one.overflows = 0;
        out.push_back(one);
    }
    return out;
}

// Jobs run by finish(), on the test thread, unless `adjust` gives them a worker.
struct RecordFixture : SessionHolder {
    FakeRecorder port;
    Harness harness;

    // `takeIds` are pending takes the bundle holds from the start; with
    // `committed`, takes an earlier engine committed.
    explicit RecordFixture(bool withRecordPort = true, const std::vector<std::string>& takeIds = {},
                           const std::function<void(ServerOptions&)>& adjust = {}, bool committed = false)
        : port(session, writeTakes(session, takeIds)),
          harness(committedFirst(takeIds, committed), options(withRecordPort, adjust)) {}

    session::Session& committedFirst(const std::vector<std::string>& takeIds, bool committed) {
        if (committed) {
            session::commitTakes(session, takeIds, "tester", "t");
            port.pending.clear();
        }
        return session;
    }

    // record.recover_take {accept: true}: the job its reply names.
    std::string accept(ConnectionId c, const std::string& takeId, const std::optional<std::string>& trackId = {}) {
        Object params{{"takeId", Value(takeId)}, {"accept", Value(true)}};
        if (trackId) {
            params.emplace_back("trackId", Value(*trackId));
        }
        const Value reply = harness.ok(c, "record.recover_take", Value(std::move(params)));
        CHECK(at(reply, "kind").asString() == "record.recover_take");
        CHECK(at(reply, "state").kind() == Value::Kind::string);
        return at(reply, "jobId").asString();
    }
    Value status(ConnectionId c, const std::string& jobId) {
        return harness.ok(c, "job.status", Value(Object{{"jobId", Value(jobId)}}));
    }
    // Prepares and commits what is queued; the job's status.
    Value finish(ConnectionId c, const std::string& jobId) {
        harness.server.runJobs();
        harness.server.pump();
        return status(c, jobId);
    }

    ServerOptions options(bool withRecordPort, const std::function<void(ServerOptions&)>& adjust) {
        ServerOptions out = manualOptions();
        out.jobs.workerThread = false;
        if (adjust) {
            adjust(out);
        }
        out.transportPort = &port;
        if (withRecordPort) {
            out.recordPort = &port;
        }
        return out;
    }
};

Value armParams(const std::string& trackId, bool armed) {
    return Value(Object{{"trackId", Value(trackId)}, {"armed", Value(armed)}});
}

Value enabled(bool on) {
    return Value(Object{{"enabled", Value(on)}});
}

std::vector<Value> eventsOf(const Harness& f, ConnectionId connection, const std::string& type) {
    std::vector<Value> out;
    for (Value& event : f.events(connection)) {
        if (at(event, "type").asString() == type) {
            out.push_back(std::move(event));
        }
    }
    return out;
}

std::vector<std::string> strings(const Value& array) {
    std::vector<std::string> out;
    for (const Value& v : array.asArray()) {
        out.push_back(v.asString());
    }
    return out;
}

bool lists(const Value& array, const std::string& name) {
    const auto& items = array.asArray();
    return std::any_of(items.begin(), items.end(), [&](const Value& v) { return v.asString() == name; });
}

}  // namespace

TEST_CASE("engine.select_device passes inputId and returns the device with its input",
          "[protocol][record][devices]") {
    RecordFixture f;
    const ConnectionId c = f.harness.authed();

    const Value device = f.harness.ok(c, "engine.select_device",
                                      Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
    const Value& input = at(device, "input");
    CHECK(at(input, "id").asString() == "fake");
    CHECK(at(input, "channels").asNumber() == 2);
    CHECK(at(input, "latencyFrames").asNumber() == 256);
    REQUIRE(f.port.selections.size() == 1);
    CHECK(f.port.selections[0].second == std::optional<std::string>("fake"));

    const Value plain = f.harness.ok(c, "engine.select_device", Value(Object{{"id", Value("fake")}}));
    CHECK(at(plain, "input").kind() == Value::Kind::null);
    CHECK_FALSE(f.port.selections.back().second.has_value());

    CHECK(errorCode(f.harness.call(c, "engine.select_device",
                                   Value(Object{{"id", Value("fake")}, {"inputId", Value(2)}}))) == "invalid_params");
    CHECK(errorCode(f.harness.call(c, "engine.select_device",
                                   Value(Object{{"id", Value("fake")}, {"inputId", Value("nope")}}))) == "not_found");
    CHECK(f.port.selections.size() == 3);  // the non-string inputId reached nothing

    const Value listed = f.harness.ok(c, "engine.devices");
    const auto& devices = at(listed, "devices").asArray();
    REQUIRE(devices.size() == 2);
    CHECK(at(devices[0], "inputChannels").asNumber() == 2);
    CHECK(at(devices[0], "outputChannels").asNumber() == 2);
    CHECK(at(devices[1], "inputChannels").kind() == Value::Kind::null);
    CHECK(at(devices[1], "outputChannels").kind() == Value::Kind::null);
}

TEST_CASE("record.arm validates its params and answers the record state", "[protocol][record][arm]") {
    RecordFixture f;
    const ConnectionId c = f.harness.authed();
    for (const Value& params : {Value(Object{}), Value(Object{{"trackId", Value("trk_1")}}),
                                Value(Object{{"armed", Value(true)}}),
                                Value(Object{{"trackId", Value(1)}, {"armed", Value(true)}}),
                                Value(Object{{"trackId", Value("trk_1")}, {"armed", Value("yes")}})}) {
        INFO(canonical(params));
        CHECK(errorCode(f.harness.call(c, "record.arm", params)) == "invalid_params");
    }
    CHECK(f.port.calls == 0);

    const Value state = f.harness.ok(c, "record.arm", armParams("trk_1", true));
    CHECK_FALSE(at(state, "recording").asBool());
    CHECK(strings(at(state, "armed")) == std::vector<std::string>{"trk_1"});
    CHECK(at(state, "takes").asArray().empty());

    for (const std::string& code : {std::string("no_device"), std::string("no_input"), std::string("not_found"),
                                    std::string("invalid_state")}) {
        f.port.refusal = code;
        CHECK(errorCode(f.harness.call(c, "record.arm", armParams("trk_2", true))) == code);
    }
}

TEST_CASE("record methods honour expectedRevision and the idempotency cache", "[protocol][record]") {
    RecordFixture f;
    const ConnectionId c = f.harness.authed();
    const std::string request = f.harness.request("req_arm", "record.arm", armParams("trk_1", true));
    f.harness.transport.deliver(c, request);
    f.harness.server.pump();
    f.harness.transport.deliver(c, request);
    f.harness.server.pump();
    const auto sent = f.harness.transport.sent(c);
    REQUIRE(sent.size() == 3);  // the auth reply and two identical responses
    CHECK(sent[1] == sent[2]);
    CHECK(f.port.calls == 1);

    const std::string stale = jcs::canonicalize(Value(Object{{"requestId", Value("req_stale")},
                                                             {"sessionId", Value(f.harness.server.sessionId())},
                                                             {"method", Value("transport.record")},
                                                             {"params", enabled(true)},
                                                             {"expectedRevision", Value("r999")}}));
    f.harness.transport.deliver(c, stale);
    f.harness.server.pump();
    CHECK(errorCode(json::parse(f.harness.transport.sent(c).back())) == "revision_mismatch");
    CHECK(f.port.calls == 1);
}

TEST_CASE("transport.record validates enabled and answers the transport state", "[protocol][record]") {
    RecordFixture f;
    const ConnectionId c = f.harness.authed();
    CHECK(errorCode(f.harness.call(c, "transport.record")) == "invalid_params");
    CHECK(errorCode(f.harness.call(c, "transport.record", Value(Object{{"enabled", Value(1)}}))) == "invalid_params");
    f.port.refusal = "nothing_armed";
    CHECK(errorCode(f.harness.call(c, "transport.record", enabled(true))) == "nothing_armed");
    f.port.refusal = "no_input";
    CHECK(errorCode(f.harness.call(c, "transport.record", enabled(true))) == "no_input");
    f.port.refusal.reset();

    f.harness.ok(c, "record.arm", armParams("trk_1", true));
    const Value started = f.harness.ok(c, "transport.record", enabled(true));
    CHECK(at(started, "recording").asBool());
    CHECK(at(started, "playing").asBool());
    CHECK(strings(at(started, "armed")) == std::vector<std::string>{"trk_1"});
    const Value status = f.harness.ok(c, "engine.status");
    CHECK(at(status, "recording").asBool());
    CHECK(strings(at(status, "armed")) == std::vector<std::string>{"trk_1"});
}

TEST_CASE("without a record port the record methods are not_supported", "[protocol][record]") {
    RecordFixture f(false);
    const ConnectionId c = f.harness.authed();
    CHECK(errorCode(f.harness.call(c, "record.arm", armParams("trk_1", true))) == "not_supported");
    CHECK(errorCode(f.harness.call(c, "transport.record", enabled(true))) == "not_supported");
    CHECK(errorCode(f.harness.call(
              c, "record.recover_take", Value(Object{{"takeId", Value("take_1")}, {"accept", Value(true)}}))) ==
          "not_supported");
    const Value capabilities = f.harness.ok(c, "engine.capabilities");
    CHECK_FALSE(at(at(capabilities, "features"), "recording").asBool());
}

TEST_CASE("record.changed reaches every subscribed connection whenever the record state changes",
          "[protocol][record][events]") {
    RecordFixture f;
    const ConnectionId a = f.harness.authed(true);
    const ConnectionId b = f.harness.authed(true);

    f.harness.ok(a, "record.arm", armParams("trk_1", true));
    for (const ConnectionId c : {a, b}) {
        const auto events = eventsOf(f.harness, c, "record.changed");
        REQUIRE(events.size() == 1);
        CHECK(strings(at(events[0], "armed")) == std::vector<std::string>{"trk_1"});
        CHECK_FALSE(at(events[0], "recording").asBool());
    }
    f.harness.ok(a, "record.arm", armParams("trk_1", true));  // unchanged: no event
    CHECK(eventsOf(f.harness, b, "record.changed").size() == 1);

    f.harness.ok(a, "transport.record", enabled(true));
    CHECK(eventsOf(f.harness, b, "record.changed").size() == 2);

    // The host's tick moves the take on; the next pump publishes it.
    f.port.recordState_.takes[0].startFrame = 96'000;
    f.harness.server.pump();
    f.port.recordState_.takes[0].durableFrames = 48'000;
    f.harness.server.pump();
    f.harness.server.pump();  // nothing changed: no event
    auto events = eventsOf(f.harness, b, "record.changed");
    REQUIRE(events.size() == 4);
    const Value& take = at(events[3], "takes").asArray().at(0);
    CHECK(at(take, "takeId").asString() == "take_trk_1");
    CHECK(at(take, "trackId").asString() == "trk_1");
    CHECK(at(take, "startFrame").asString() == "96000");
    CHECK(at(take, "durableFrames").asString() == "48000");
    CHECK(take.find("endedBy") == nullptr);

    // An early end the host's tick found: the end, with endedBy and overflows,
    // and the commit it made as session.changed.
    const std::string headBefore = f.session.history().head().envelope.id;
    f.port.endedBy = "overflow";
    f.port.overflows = 3;
    f.port.endRecording();
    f.harness.server.pump();
    events = eventsOf(f.harness, b, "record.changed");
    REQUIRE(events.size() == 5);
    CHECK_FALSE(at(events[4], "recording").asBool());
    const Value& ended = at(events[4], "takes").asArray().at(0);
    CHECK(at(ended, "endedBy").asString() == "overflow");
    CHECK(at(ended, "overflows").asString() == "3");
    const auto changed = eventsOf(f.harness, b, "session.changed");
    REQUIRE_FALSE(changed.empty());
    CHECK(at(changed.back(), "revision").asString() == f.session.history().head().envelope.id);
    CHECK(at(changed.back(), "revision").asString() != headBefore);
}

// m6b-overflow-continue: a track has several takes in one recording.
TEST_CASE("record.changed lists both takes of a track after an overflow", "[protocol][record][events]") {
    RecordFixture f;
    const ConnectionId c = f.harness.authed(true);
    f.harness.ok(c, "record.arm", armParams("trk_1", true));
    f.harness.ok(c, "transport.record", enabled(true));
    f.port.recordState_.takes[0].startFrame = 96'000;
    f.harness.server.pump();
    const std::size_t before = eventsOf(f.harness, c, "record.changed").size();
    const std::size_t revisions = eventsOf(f.harness, c, "session.changed").size();

    // What the host's tick leaves after an overflow.
    f.port.recordState_.takes[0].durableFrames = 4'096;
    f.port.recordState_.takes[0].endedBy = "overflow";
    f.port.recordState_.takes[0].overflows = 12;
    f.port.recordState_.takes.push_back(RecordTakeState{"take_next", "trk_1", std::nullopt, 0, {}, 0});
    f.harness.server.pump();
    f.port.recordState_.takes[1].startFrame = 103'168;
    f.port.recordState_.takes[1].durableFrames = 24'000;
    f.harness.server.pump();
    auto events = eventsOf(f.harness, c, "record.changed");
    REQUIRE(events.size() == before + 2);
    for (std::size_t i = before; i < events.size(); ++i) {
        CHECK(at(events[i], "recording").asBool());
        const auto& takes = at(events[i], "takes").asArray();
        REQUIRE(takes.size() == 2);
        CHECK(at(takes[0], "takeId").asString() == "take_trk_1");
        CHECK(at(takes[0], "trackId").asString() == "trk_1");
        CHECK(at(takes[0], "endedBy").asString() == "overflow");
        CHECK(at(takes[0], "overflows").asString() == "12");
        CHECK(at(takes[1], "takeId").asString() == "take_next");
        CHECK(at(takes[1], "trackId").asString() == "trk_1");
        CHECK(takes[1].find("endedBy") == nullptr);
        CHECK(takes[1].find("overflows") == nullptr);
    }
    CHECK(at(at(events[before], "takes").asArray()[1], "startFrame").isNull());
    CHECK(at(at(events.back(), "takes").asArray()[1], "startFrame").asString() == "103168");
    CHECK(at(f.harness.ok(c, "engine.status"), "recording").asBool());
    CHECK(eventsOf(f.harness, c, "session.changed").size() == revisions);  // nothing committed yet

    // The end: the event, engine.status and session.sync say the same.
    const Value ended = f.harness.ok(c, "transport.record", enabled(false));
    CHECK_FALSE(at(ended, "recording").asBool());
    events = eventsOf(f.harness, c, "record.changed");
    CHECK_FALSE(at(events.back(), "recording").asBool());
    const auto& last = at(events.back(), "takes").asArray();
    REQUIRE(last.size() == 2);
    CHECK(at(last[0], "endedBy").asString() == "overflow");
    CHECK(at(last[0], "overflows").asString() == "12");
    CHECK(at(last[1], "endedBy").asString() == "stop");
    CHECK_FALSE(at(f.harness.ok(c, "engine.status"), "recording").asBool());
    CHECK(eventsOf(f.harness, c, "session.changed").size() == revisions + 1);
    CHECK(at(f.harness.ok(c, "session.sync"), "pendingTakes").asArray().empty());
}

// m6b-loop-takes: the range of a loop recording, and the pass each take is in.
TEST_CASE("the record state carries the loop and each take's pass, and a wrap is published",
          "[protocol][record][events][loop]") {
    RecordFixture f;
    const ConnectionId c = f.harness.authed(true);
    const Value idle = f.harness.ok(c, "record.arm", armParams("trk_1", true));
    CHECK(at(idle, "loop").isNull());  // always there, null outside a loop recording
    f.harness.ok(c, "transport.record", enabled(true));
    const Value straight = eventsOf(f.harness, c, "record.changed").back();
    CHECK(at(straight, "loop").isNull());
    CHECK(at(at(straight, "takes").asArray().at(0), "pass").asNumber() == 1);
    f.harness.ok(c, "transport.record", enabled(false));

    f.harness.ok(c, "transport.record", enabled(true));
    f.port.recordState_.loop = protocol::RecordLoop{96'000, 192'000};
    f.port.recordState_.takes[0].startFrame = 96'000;
    f.harness.server.pump();
    const std::size_t before = eventsOf(f.harness, c, "record.changed").size();
    for (const int pass : {2, 3}) {
        f.port.recordState_.takes[0].pass = pass;  // the host's tick after a wrap
        f.harness.server.pump();
        f.harness.server.pump();  // nothing new, nothing sent
        const auto events = eventsOf(f.harness, c, "record.changed");
        REQUIRE(events.size() == before + static_cast<std::size_t>(pass) - 1);
        CHECK(at(at(events.back(), "loop"), "left").asString() == "96000");
        CHECK(at(at(events.back(), "loop"), "right").asString() == "192000");
        CHECK(at(at(events.back(), "takes").asArray().at(0), "pass").asNumber() == pass);
        CHECK(at(events.back(), "recording").asBool());
    }
}

TEST_CASE("engine.capabilities reports features.loopRecording with a record port", "[protocol][record][loop]") {
    RecordFixture f;
    CHECK(at(at(f.harness.ok(f.harness.authed(), "engine.capabilities"), "features"), "loopRecording").asBool());
    RecordFixture without(false);
    CHECK_FALSE(
        at(at(without.harness.ok(without.harness.authed(), "engine.capabilities"), "features"), "loopRecording").asBool());
}

TEST_CASE("transport.record off and transport.stop publish the commit they made", "[protocol][record][events]") {
    RecordFixture f;
    const ConnectionId c = f.harness.authed(true);
    f.harness.ok(c, "record.arm", armParams("trk_1", true));
    f.harness.ok(c, "transport.record", enabled(true));
    const std::size_t before = eventsOf(f.harness, c, "session.changed").size();
    const Value ended = f.harness.ok(c, "transport.record", enabled(false));
    CHECK_FALSE(at(ended, "recording").asBool());
    auto changed = eventsOf(f.harness, c, "session.changed");
    REQUIRE(changed.size() == before + 1);
    CHECK(at(changed.back(), "revision").asString() == f.session.history().head().envelope.id);

    f.harness.ok(c, "transport.record", enabled(true));
    f.harness.ok(c, "transport.stop");
    changed = eventsOf(f.harness, c, "session.changed");
    REQUIRE(changed.size() == before + 2);
    CHECK(at(changed.back(), "revision").asString() == f.session.history().head().envelope.id);
}

TEST_CASE("the auth reply and session.sync carry the pending takes", "[protocol][record][sync]") {
    RecordFixture f(true, {"take_crash"});  // a take a crash left: listed from the start

    const ConnectionId c = f.harness.authed(true);
    const Value reply = json::parse(f.harness.transport.sent(c).at(0));
    const auto& listed = at(reply, "pendingTakes").asArray();
    REQUIRE(listed.size() == 1);
    CHECK(at(listed[0], "takeId").asString() == "take_crash");
    CHECK(at(listed[0], "trackId").asString() == "trk_1");
    CHECK(at(listed[0], "channels").asNumber() == 1);
    CHECK(at(listed[0], "sampleRate").asNumber() == 48'000);
    CHECK(at(listed[0], "startFrame").asString() == "4800");
    CHECK(at(listed[0], "endedBy").asString() == "device");

    const Value sync = f.harness.ok(c, "session.sync");
    REQUIRE(at(sync, "pendingTakes").asArray().size() == 1);
    CHECK(at(at(sync, "pendingTakes").asArray()[0], "takeId").asString() == "take_crash");

    const std::string jobId = f.accept(c, "take_crash");
    CHECK(at(f.harness.ok(c, "session.sync"), "pendingTakes").asArray().size() == 1);  // until it commits
    const Value accepted = f.finish(c, jobId);
    REQUIRE(at(accepted, "state").asString() == "done");
    CHECK(at(at(at(accepted, "result"), "revision"), "id").asString() == f.session.history().head().envelope.id);
    CHECK(at(f.harness.ok(c, "session.sync"), "pendingTakes").asArray().empty());
    const ConnectionId later = f.harness.authed(false);
    CHECK(at(json::parse(f.harness.transport.sent(later).at(0)), "pendingTakes").asArray().empty());
}

TEST_CASE("record.recover_take commits or trashes, and a repeat answers the same", "[protocol][record][recover]") {
    RecordFixture f(true, {"take_drop", "take_keep"});
    const ConnectionId c = f.harness.authed(true);

    CHECK(errorCode(f.harness.call(c, "record.recover_take", Value(Object{{"takeId", Value("take_keep")}}))) ==
          "invalid_params");
    CHECK(errorCode(f.harness.call(c, "record.recover_take", Value(Object{{"accept", Value(true)}}))) ==
          "invalid_params");

    const std::string jobId = f.accept(c, "take_keep");
    const Value first = f.finish(c, jobId);
    REQUIRE(at(first, "state").asString() == "done");
    CHECK(at(at(first, "result"), "takeId").asString() == "take_keep");
    CHECK(f.session.history().head().document.clip("clp_take_keep") != nullptr);
    const std::size_t changes = eventsOf(f.harness, c, "session.changed").size();
    CHECK(changes == 1);
    CHECK(f.accept(c, "take_keep") == jobId);
    CHECK(canonical(f.finish(c, jobId)) == canonical(first));
    CHECK(eventsOf(f.harness, c, "session.changed").size() == changes);  // nothing new committed

    const Value trashed = f.harness.ok(
        c, "record.recover_take", Value(Object{{"takeId", Value("take_drop")}, {"accept", Value(false)}}));
    CHECK(at(trashed, "takeId").asString() == "take_drop");
    CHECK(at(trashed, "trashed").asBool());
    const Value trashedAgain = f.harness.ok(
        c, "record.recover_take", Value(Object{{"takeId", Value("take_drop")}, {"accept", Value(false)}}));
    CHECK(canonical(trashedAgain) == canonical(trashed));

    f.port.refusal = "take_not_found";
    CHECK(errorCode(f.harness.call(
              c, "record.recover_take", Value(Object{{"takeId", Value("take_x")}, {"accept", Value(true)}}))) ==
          "take_not_found");
}

TEST_CASE("engine.capabilities lists the record methods, track.set_input and features.recording",
          "[protocol][record][capabilities]") {
    RecordFixture f;
    const Value capabilities = f.harness.ok(f.harness.authed(), "engine.capabilities");
    for (const char* name : {"record.arm", "transport.record", "record.recover_take", "engine.select_device"}) {
        INFO(name);
        CHECK(lists(at(capabilities, "methods"), name));
    }
    CHECK(lists(at(capabilities, "commands"), "track.set_input"));
    CHECK(at(at(capabilities, "features"), "recording").asBool());
}

// m5b-engine-monitoring (Protocol v0 item 33).
TEST_CASE("engine.capabilities lists track.set_monitor and features.monitoring", "[protocol][record][monitor]") {
    {
        RecordFixture f;
        const Value capabilities = f.harness.ok(f.harness.authed(), "engine.capabilities");
        CHECK(lists(at(capabilities, "commands"), "track.set_monitor"));
        CHECK(at(at(capabilities, "features"), "monitoring").asBool());
    }
    {
        RecordFixture f;
        f.port.monitoring = false;  // an engine that records no input
        const Value capabilities = f.harness.ok(f.harness.authed(), "engine.capabilities");
        CHECK_FALSE(at(at(capabilities, "features"), "monitoring").asBool());
    }
    {
        RecordFixture f(false);
        const Value capabilities = f.harness.ok(f.harness.authed(), "engine.capabilities");
        CHECK(lists(at(capabilities, "commands"), "track.set_monitor"));  // a command either way
        CHECK_FALSE(at(at(capabilities, "features"), "monitoring").asBool());
    }
}

TEST_CASE("engine.status carries monitorRoundTripFrames, null without an input", "[protocol][record][monitor]") {
    RecordFixture f;
    const ConnectionId c = f.harness.authed();
    const Value none = f.harness.ok(c, "engine.status");
    const Value* missing = none.find("monitorRoundTripFrames");
    REQUIRE(missing != nullptr);
    CHECK(missing->isNull());
    f.port.roundTrip = 512;
    const Value status = f.harness.ok(c, "engine.status");
    REQUIRE(at(status, "monitorRoundTripFrames").kind() == Value::Kind::number);
    CHECK(at(status, "monitorRoundTripFrames").asNumber() == 512.0);
}

// m5b-engine-record: an orphan take (its track removed) is recovered onto the
// track the client names; trackId is passed through, and is optional.
TEST_CASE("record.recover_take passes an optional trackId to the record port", "[protocol][record][recover]") {
    RecordFixture f(true, {"take_orphan", "take_plain", "take_lost"});
    const ConnectionId c = f.harness.authed(true);

    CHECK(errorCode(f.harness.call(c, "record.recover_take",
                                   Value(Object{{"takeId", Value("take_orphan")},
                                                {"accept", Value(true)},
                                                {"trackId", Value(42)}}))) == "invalid_params");
    f.harness.commit(c, Array{trackAdd("trk_2")});
    const std::string moved = f.accept(c, "take_orphan", "trk_2");
    const std::string plain = f.accept(c, "take_plain");
    // The track a take is asked onto goes while the job is queued.
    f.harness.commit(c, Array{trackAdd("trk_3")});
    const std::string lost = f.accept(c, "take_lost", "trk_3");
    f.harness.commit(c, Array{Value(Object{{"op", Value("track.remove")}, {"trackId", Value("trk_3")}})});
    REQUIRE(f.port.recoverTrackIds.size() == 3);
    CHECK(f.port.recoverTrackIds[0] == std::optional<std::string>("trk_2"));
    CHECK_FALSE(f.port.recoverTrackIds[1].has_value());
    CHECK(at(f.finish(c, moved), "state").asString() == "done");
    CHECK(at(f.status(c, plain), "state").asString() == "done");
    const model::Document& doc = f.session.history().head().document;
    CHECK(doc.clip("clp_take_orphan")->trackId == "trk_2");
    CHECK(doc.clip("clp_take_plain")->trackId == "trk_1");

    // Placed against the head at the commit: the job fails, the take stays pending,
    // and a new accept is a new job.
    const Value failed = f.status(c, lost);
    CHECK(at(failed, "state").asString() == "failed");
    CHECK(at(at(failed, "error"), "code").asString() == "not_found");
    CHECK(session::pendingTakes(f.session.bundlePath()).size() == 1);
    const std::string retried = f.accept(c, "take_lost");
    CHECK(retried != lost);
    CHECK(at(f.finish(c, retried), "state").asString() == "done");
}

// ---- m6b-commit-off-thread ------------------------------------------------------

TEST_CASE("record.changed carries committing, and the commit is published when it ends",
          "[protocol][record][events][commit]") {
    RecordFixture f;
    f.port.holdCommit = true;
    const ConnectionId c = f.harness.authed(true);
    CHECK_FALSE(at(f.harness.ok(c, "record.arm", armParams("trk_1", true)), "committing").asBool());
    f.harness.ok(c, "transport.record", enabled(true));
    CHECK_FALSE(at(eventsOf(f.harness, c, "record.changed").back(), "committing").asBool());
    const std::size_t revisions = eventsOf(f.harness, c, "session.changed").size();

    CHECK_FALSE(at(f.harness.ok(c, "transport.record", enabled(false)), "recording").asBool());
    const Value during = eventsOf(f.harness, c, "record.changed").back();
    CHECK_FALSE(at(during, "recording").asBool());
    CHECK(at(during, "committing").asBool());
    CHECK(at(at(during, "takes").asArray().at(0), "endedBy").asString() == "stop");
    CHECK(eventsOf(f.harness, c, "session.changed").size() == revisions);

    // The host's tick commits; a request that commits too, in the pump that
    // publishes it, does not overtake it.
    f.port.commitRecording();
    const std::string committed = f.session.history().head().envelope.id;
    f.harness.commit(c, Array{trackAdd("trk_after")});
    const std::vector<Value> changed = eventsOf(f.harness, c, "session.changed");
    REQUIRE(changed.size() == revisions + 2);
    CHECK(at(changed[revisions], "revision").asString() == committed);
    std::vector<std::string> order;
    for (const Value& event : f.harness.events(c)) {
        order.push_back(at(event, "type").asString());
    }
    REQUIRE(order.size() >= 3);
    CHECK(std::vector<std::string>(order.end() - 3, order.end()) ==
          std::vector<std::string>{"session.changed", "record.changed", "session.changed"});
    CHECK_FALSE(at(eventsOf(f.harness, c, "record.changed").back(), "committing").asBool());
}

TEST_CASE("while a recording commits, a new one and its tracks' removal are refused over the wire",
          "[protocol][record][commit]") {
    RecordFixture f(true, {"take_any"});  // makes trk_1
    f.port.holdCommit = true;
    const ConnectionId c = f.harness.authed();
    f.harness.ok(c, "record.arm", armParams("trk_1", true));
    f.harness.ok(c, "transport.record", enabled(true));
    f.harness.ok(c, "transport.record", enabled(false));
    const Value removal(Object{
        {"commands", Value(Array{Value(Object{{"op", Value("track.remove")}, {"trackId", Value("trk_1")}})})}});
    CHECK(errorCode(f.harness.call(c, "transport.record", enabled(true))) == "invalid_state");
    CHECK(errorCode(f.harness.call(c, "command.execute", removal)) == "track_recording");
    f.port.commitRecording();
    f.harness.ok(c, "command.execute", removal);
    f.harness.ok(c, "transport.record", enabled(true));
}

namespace {

// ServerOptions::prepareTake held on the jobs worker until the test lets it go, or
// until it is cancelled.
struct HeldPreparation {
    std::promise<void> reached;
    std::atomic<bool> released{false};

    void attach(ServerOptions& options) {
        options.jobs.workerThread = true;
        options.prepareTake = [this](const std::filesystem::path& bundle, const std::string& takeId,
                                     const std::atomic<bool>* cancel) {
            reached.set_value();
            while (!released && !*cancel) {
                std::this_thread::yield();
            }
            return session::prepareTake(bundle, takeId, cancel);
        };
    }
    void waitReached() {
        REQUIRE(reached.get_future().wait_for(std::chrono::seconds(60)) == std::future_status::ready);
    }
};

}  // namespace

TEST_CASE("record.recover_take accept is a job that holds no request up", "[protocol][record][recover][commit]") {
    HeldPreparation gate;
    RecordFixture f(true, {"take_held"}, [&](ServerOptions& options) { gate.attach(options); });
    const ConnectionId c = f.harness.authed(true);
    const ConnectionId other = f.harness.authed(true);

    const std::string jobId = f.accept(c, "take_held");
    gate.waitReached();
    // Held: the same connection and another are answered.
    CHECK(at(f.harness.ok(c, "engine.status"), "device").kind() == Value::Kind::object);
    f.harness.commit(other, Array{trackAdd("trk_2")});
    CHECK(at(f.status(other, jobId), "state").asString() == "running");
    CHECK(f.status(c, jobId).find("progress") == nullptr);
    CHECK(f.accept(other, "take_held") == jobId);
    CHECK(errorCode(f.harness.call(c, "record.recover_take",
                                   Value(Object{{"takeId", Value("take_held")}, {"accept", Value(false)}}))) ==
          "invalid_state");
    CHECK(session::pendingTakes(f.session.bundlePath()).size() == 1);
    CHECK(f.session.history().head().document.clip("clp_take_held") == nullptr);

    gate.released = true;
    while (at(f.status(c, jobId), "state").asString() == "running") {
        std::this_thread::yield();  // each job.status pumps, and a pump commits
    }
    const Value done = f.status(c, jobId);
    INFO(canonical(done));
    REQUIRE(at(done, "state").asString() == "done");
    const std::string revision = at(at(at(done, "result"), "revision"), "id").asString();
    CHECK(revision == f.session.history().head().envelope.id);
    CHECK(at(eventsOf(f.harness, other, "session.changed").back(), "revision").asString() == revision);
    CHECK(at(f.harness.ok(other, "session.sync"), "pendingTakes").asArray().empty());
    CHECK(f.accept(other, "take_held") == jobId);
    CHECK(session::pendingTakes(f.session.bundlePath()).empty());
}

TEST_CASE("an accept whose revision exists is done and keeps its peaks, whatever fails after the commit",
          "[protocol][record][recover][commit]") {
    test::FailingAuditionPort audition;
    RecordFixture f(true, {"take_kept"}, [&](ServerOptions& options) { options.auditionPort = &audition; });
    const ConnectionId c = f.harness.authed();
    const Value done = f.finish(c, f.accept(c, "take_kept"));
    INFO(canonical(done));
    CHECK(audition.calls == 1);
    REQUIRE(at(done, "state").asString() == "done");
    CHECK(at(at(at(done, "result"), "revision"), "id").asString() == f.session.history().head().envelope.id);
    const model::Media* media = f.session.history().head().document.media("med_take_kept");
    REQUIRE(media != nullptr);
    CHECK(std::filesystem::exists(f.session.bundlePath() / "peaks" / (hash::toHex(media->contentHash) + ".peaks")));
    CHECK(at(f.harness.ok(c, "session.sync"), "pendingTakes").asArray().empty());
}

TEST_CASE("accepting a take committed before answers a done job with its revision",
          "[protocol][record][recover][commit]") {
    RecordFixture f(true, {"take_old"}, {}, true);
    const std::string committed = f.session.history().head().envelope.id;
    const ConnectionId c = f.harness.authed();
    const std::string jobId = f.accept(c, "take_old");
    const Value status = f.status(c, jobId);
    REQUIRE(at(status, "state").asString() == "done");
    CHECK(at(at(at(status, "result"), "revision"), "id").asString() == committed);
    CHECK(f.accept(c, "take_old") == jobId);
    CHECK(f.session.history().head().envelope.id == committed);
}

TEST_CASE("session.open and the server's stop cancel an accept; its take stays pending",
          "[protocol][record][recover][commit][cancel]") {
    const bool byOpen = GENERATE(true, false);
    INFO((byOpen ? "session.open" : "stop"));
    HeldPreparation gate;
    std::optional<session::Session> opened;
    RecordFixture f(true, {"take_first", "take_queued"}, [&](ServerOptions& options) {
        gate.attach(options);
        options.openSession = [&](const std::filesystem::path& path) -> session::Session& {
            opened.emplace(session::Session::open(path));
            return *opened;
        };
    });
    const std::filesystem::path other = f.dir.bundle().parent_path() / "Other.siann";
    {
        session::Session created =
            session::Session::create(other, model::Document::create("Other", 48'000), "tester", "t");
    }
    const ConnectionId c = f.harness.authed();
    const std::string running = f.accept(c, "take_first");
    const std::string queued = f.accept(c, "take_queued");
    gate.waitReached();
    const std::size_t revisions = f.session.history().revisions().size();
    if (byOpen) {
        const std::u8string path = other.u8string();
        f.harness.ok(c, "session.open", Value(Object{{"path", Value(std::string(path.begin(), path.end()))}}));
        REQUIRE(f.harness.server.waitJob(running, std::chrono::milliseconds(60'000)));
        f.harness.server.pump();
        CHECK(opened->history().revisions().size() == 1);
    } else {
        f.harness.server.stop();
    }
    for (const std::string& jobId : {running, queued}) {
        const std::optional<Value> status = f.harness.server.jobStatus(jobId);
        REQUIRE(status.has_value());
        CHECK(at(*status, "state").asString() == "failed");
        CHECK(at(at(*status, "error"), "code").asString() == "cancelled");
    }
    CHECK(f.session.history().revisions().size() == revisions);
    CHECK(session::pendingTakes(f.session.bundlePath()).size() == 2);
    CHECK_FALSE(std::filesystem::exists(f.session.bundlePath() / "peaks"));
}

TEST_CASE("the first peaks request for a committed take is answered from the cache",
          "[protocol][record][peaks][commit]") {
    RecordFixture f(true, {"take_peaks"});
    const ConnectionId c = f.harness.authed();
    REQUIRE(at(f.finish(c, f.accept(c, "take_peaks")), "state").asString() == "done");
    const model::Media* media = f.session.history().head().document.media("med_take_peaks");
    REQUIRE(media != nullptr);
    const protocol::HttpResponse response = f.harness.transport.http(
        protocol::HttpRequest{"GET",
                              "/v0/peaks/" + hash::toHex(media->contentHash),
                              {{"authorization", "Bearer " + f.harness.server.token()}},
                              {}});
    CHECK(response.status == 200);
    media::WavFileReader reader(session::mediaPath(f.session.bundlePath(), media->contentHash));
    CHECK(media::decodePeaks(response.body) == media::computePeaks(reader));
    CHECK(f.harness.server.runJobs() == 0);  // nothing to compute
}

// m6b-midi-record: every take of the record state and of pendingTakes carries its
// kind, and a record port reports features.midiRecording beside features.recording.
TEST_CASE("each take carries its kind, and engine.capabilities reports features.midiRecording", "[protocol][record][midi]") {
    RecordState state;
    state.recording = true;
    state.armed = {"trk_keys", "trk_vox"};
    state.takes.push_back(RecordTakeState{"take_a", "trk_vox"});
    RecordTakeState midi{"take_m", "trk_keys"};
    midi.kind = "midi";
    midi.startFrame = 4'800;
    midi.durableFrames = 24'000;
    state.takes.push_back(midi);
    const Value json(protocol::recordStateJson(state));
    const auto& takes = at(json, "takes").asArray();
    REQUIRE(takes.size() == 2);
    CHECK(at(takes[0], "kind").asString() == "audio");
    CHECK(at(takes[1], "kind").asString() == "midi");
    CHECK(at(takes[1], "durableFrames").asString() == "24000");

    protocol::PendingTake pendingMidi;
    pendingMidi.takeId = "take_m";
    pendingMidi.trackId = "trk_keys";
    pendingMidi.kind = "midi";
    pendingMidi.channels = 0;
    pendingMidi.sampleRate = 48'000;
    protocol::PendingTake pendingAudio;
    pendingAudio.takeId = "take_a";
    pendingAudio.trackId = "trk_vox";
    const Value listed = protocol::pendingTakesJson({pendingAudio, pendingMidi});
    REQUIRE(listed.asArray().size() == 2);
    CHECK(at(listed.asArray()[0], "kind").asString() == "audio");
    CHECK(at(listed.asArray()[1], "kind").asString() == "midi");
    CHECK(at(listed.asArray()[1], "channels").asNumber() == 0);

    RecordFixture f;
    CHECK(at(at(f.harness.ok(f.harness.authed(), "engine.capabilities"), "features"), "midiRecording").asBool());
    RecordFixture without(false);
    CHECK_FALSE(
        at(at(without.harness.ok(without.harness.authed(), "engine.capabilities"), "features"), "midiRecording").asBool());
}

TEST_CASE("the pending takes a crash left carry kind audio", "[protocol][record][midi][sync]") {
    RecordFixture f(true, {"take_crash"});
    const ConnectionId c = f.harness.authed(true);
    const Value reply = json::parse(f.harness.transport.sent(c).at(0));
    const auto& listed = at(reply, "pendingTakes").asArray();
    REQUIRE(listed.size() == 1);
    CHECK(at(listed[0], "kind").asString() == "audio");
}
