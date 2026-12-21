// audition.hear and the proposal methods through the AuditionPort (spec,
// "siann-protocol", AuditionPort; Protocol v0 item 14): a real
// playback::Auditioner on a ManualAudioDevice behind the port, pumped by the
// test. The binary links the realtime allocation guard.

#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <functional>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "live_rig.hpp"
#include "siann/playback/audition.hpp"
#include "siann/rt/realtime_thread.hpp"
#include "siann/engine_app/auditioner_port.hpp"
#include "support/mcp_agent.hpp"
#include "support/protocol_fixture.hpp"

using namespace siann;
using protocol::ConnectionId;
using protocol::ServerOptions;
using protocol::testing::at;
using engine_app::AuditionerPort;
using protocol::testing::canonical;
using protocol::testing::errorCode;
using protocol::testing::Harness;
using protocol::testing::manualOptions;
using json::Array;
using json::Object;
using json::Value;

namespace {

// live_rig's session (trk_a, trk_b, two WAV media) played on a manual device,
// its auditioner behind the port, and a protocol server over the session.
struct Rig {
    explicit Rig(playback::PlaybackOptions playbackOptions = live_rig::testOptions(),
                 const std::function<void(ServerOptions&)>& tweak = {})
        : live(media.session, playbackOptions),
          auditioner(live.engine, media.session),
          port(auditioner),
          harness(media.session, withPort(port, tweak)) {}

    static ServerOptions withPort(AuditionerPort& p, const std::function<void(ServerOptions&)>& tweak = {}) {
        ServerOptions options = manualOptions();
        options.auditionPort = &p;
        if (tweak) {
            tweak(options);
        }
        return options;
    }

    // Submits, approves and proposes a plan adding trk_c with a stereo clip;
    // returns the branch.
    std::string proposeTrackC(ConnectionId c) {
        const Array steps{json::parse(live_rig::addTrack("trk_c")),
                          json::parse(live_rig::place("clp_c", "trk_c", "med_st", 2'000, 3'000, 40'000))};
        const Value plan = harness.ok(c, "plan.submit", Value(Object{{"steps", Value(steps)}}));
        const std::string hash = at(plan, "hash").asString();
        harness.ok(c, "plan.approve", Value(Object{{"plan", Value(hash)}}));
        return at(harness.ok(c, "plan.propose", Value(Object{{"plan", Value(hash)}})), "branch").asString();
    }

    live_rig::Fixture media;
    live_rig::Live live;
    playback::Auditioner auditioner;
    AuditionerPort port;
    Harness harness;
};

Value side(const std::string& name) {
    return Value(Object{{"side", Value(name)}});
}

Value branch(const std::string& name) {
    return Value(Object{{"branch", Value(name)}});
}

}  // namespace

TEST_CASE("audition.hear switches the heard side through the auditioner and back to main",
          "[protocol][audition]") {
    Rig rig;
    rig.live.pump(10);
    const ConnectionId c = rig.harness.authed();
    const std::string b = rig.proposeTrackC(c);
    CHECK(at(rig.harness.ok(c, "session.inspect"), "heard").asString() == "main");
    const auto allocations = rt::allocationViolations();

    CHECK(at(rig.harness.ok(c, "audition.hear", side(b)), "heard").asString() == b);
    CHECK(rig.auditioner.heard() == std::optional<command::BranchId>{b});
    rig.live.pump(30);
    CHECK(rig.live.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);  // the branch graph is live
    CHECK(at(rig.harness.ok(c, "session.inspect"), "heard").asString() == b);

    CHECK(at(rig.harness.ok(c, "audition.hear", side("main")), "heard").asString() == "main");
    CHECK_FALSE(rig.auditioner.heard().has_value());
    rig.live.pump(30);
    CHECK(rig.live.engine.slots().count(playback::trackSlotKey("trk_c")) == 0);
    CHECK(rt::allocationViolations() == allocations);

    CHECK(errorCode(rig.harness.call(c, "audition.hear", side("p9"))) == "audition_not_found");
    CHECK(errorCode(rig.harness.call(c, "audition.hear", Value(Object{}))) == "invalid_params");
}

TEST_CASE("proposal.merge through the port makes main heard with the merged document", "[protocol][audition]") {
    Rig rig;
    rig.live.pump(10);
    const ConnectionId c = rig.harness.authed();
    const std::string b = rig.proposeTrackC(c);
    rig.harness.ok(c, "audition.hear", side(b));
    rig.live.pump(30);

    const Value merged = rig.harness.ok(c, "proposal.merge", branch(b));
    CHECK(at(at(merged, "revision"), "cause").asString() == "branch-merge");
    CHECK_FALSE(rig.auditioner.heard().has_value());  // main is heard at once
    CHECK(at(rig.harness.ok(c, "session.inspect"), "heard").asString() == "main");
    rig.live.pump(30);
    CHECK(rig.live.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);  // main has trk_c now
}

TEST_CASE("proposal.discard through the port returns to main", "[protocol][audition]") {
    Rig rig;
    const ConnectionId c = rig.harness.authed();
    const std::string b = rig.proposeTrackC(c);
    rig.harness.ok(c, "audition.hear", side(b));
    rig.harness.ok(c, "proposal.discard", branch(b));
    CHECK_FALSE(rig.auditioner.heard().has_value());
    CHECK(rig.media.session.history().branches().empty());
}

TEST_CASE("a budget refusal answers audition_budget_exceeded with the budget as data", "[protocol][audition]") {
    playback::PlaybackOptions options = live_rig::testOptions();
    options.auditionBudget.maxBytes = 0;
    Rig rig(options);
    const ConnectionId c = rig.harness.authed();
    const std::string b = rig.proposeTrackC(c);

    const Value response = rig.harness.call(c, "audition.hear", side(b));
    INFO(canonical(response));
    const Value& error = at(response, "error");
    CHECK(at(error, "code").asString() == "audition_budget_exceeded");
    const Value& data = at(error, "data");
    CHECK(at(data, "resource").asString() == "memory");
    CHECK(at(data, "budget").asString() == "0");
    CHECK(std::stoull(at(data, "needed").asString()) > 0);
    CHECK_FALSE(rig.auditioner.heard().has_value());
}

TEST_CASE("without an audition port audition.hear is audition_unavailable", "[protocol][audition]") {
    protocol::testing::Fixture f;
    const ConnectionId c = f.authed();
    CHECK(errorCode(f.call(c, "audition.hear", side("main"))) == "audition_unavailable");
    CHECK(at(f.ok(c, "session.inspect"), "branches").asArray().empty());
}

// audition.changed (spec, Protocol v0 item 25; protocol-events-v1.md).
namespace {

// The heard values of the audition.changed events after the first `from`.
std::vector<std::string> heardChanges(const Harness& harness, ConnectionId watcher, std::size_t& from) {
    std::vector<std::string> out;
    const auto all = harness.events(watcher);
    for (std::size_t i = from; i < all.size(); ++i) {
        if (at(all[i], "type").asString() == "audition.changed") {
            out.push_back(at(all[i], "heard").asString());
        }
    }
    from = all.size();
    return out;
}

}  // namespace

TEST_CASE("audition.changed follows audition.hear only when the heard side changes", "[protocol][audition][ui]") {
    Rig rig;
    const ConnectionId c = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string b = rig.proposeTrackC(c);
    std::size_t mark = rig.harness.events(watcher).size();

    rig.harness.ok(c, "audition.hear", side(b));
    CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{b});
    rig.harness.ok(c, "audition.hear", side(b));
    CHECK(heardChanges(rig.harness, watcher, mark).empty());
    CHECK(errorCode(rig.harness.call(c, "audition.hear", side("p9"))) == "audition_not_found");
    CHECK(heardChanges(rig.harness, watcher, mark).empty());
    rig.harness.ok(c, "audition.hear", side("main"));
    CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"main"});
    rig.harness.ok(c, "audition.hear", side("main"));
    CHECK(heardChanges(rig.harness, watcher, mark).empty());
}

TEST_CASE("audition.changed follows a merge or discard of the heard branch", "[protocol][audition][ui]") {
    Rig rig;
    const ConnectionId c = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string b = rig.proposeTrackC(c);
    rig.harness.ok(c, "audition.hear", side(b));
    std::size_t mark = rig.harness.events(watcher).size();

    SECTION("merge") {
        rig.harness.ok(c, "proposal.merge", branch(b));
        CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"main"});
    }
    SECTION("discard") {
        rig.harness.ok(c, "proposal.discard", branch(b));
        CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"main"});
    }
}

TEST_CASE("closing a branch that is not heard publishes no audition.changed", "[protocol][audition][ui]") {
    Rig rig;
    const ConnectionId c = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string b = rig.proposeTrackC(c);
    std::size_t mark = rig.harness.events(watcher).size();
    rig.harness.ok(c, "proposal.merge", branch(b));
    CHECK(heardChanges(rig.harness, watcher, mark).empty());
}

// audition.preview (m5c-engine-audition-ticked; spec, Protocol v0 item 45 and
// "Proposal audition (A/B)", decisions of 2026-12-21): a validated plan's ticked
// steps heard without approving or splitting it.
namespace {

const std::string kGainA = R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-6000})";

// trk_c (step 0), a clip on it (step 1), trk_a down (step 2); returns the hash.
std::string submitThree(Harness& harness, ConnectionId c) {
    const Array steps{json::parse(live_rig::addTrack("trk_c")),
                      json::parse(live_rig::place("clp_c", "trk_c", "med_st", 2'000, 3'000, 40'000)),
                      json::parse(kGainA)};
    return at(harness.ok(c, "plan.submit", Value(Object{{"steps", Value(steps)}})), "hash").asString();
}

Value previewOf(const std::string& hash, std::optional<Array> steps = std::nullopt) {
    Object params{{"plan", Value(hash)}};
    if (steps) {
        params.emplace_back("steps", Value(std::move(*steps)));
    }
    return Value(std::move(params));
}

Array indexes(std::initializer_list<int> values) {
    Array out;
    for (const int value : values) {
        out.push_back(Value(value));
    }
    return out;
}

std::vector<std::string> typesOf(const std::vector<Value>& events, std::size_t from) {
    std::vector<std::string> out;
    for (std::size_t i = from; i < events.size(); ++i) {
        out.push_back(at(events[i], "type").asString());
    }
    return out;
}

std::string utf8(const std::filesystem::path& path) {
    const std::u8string text = path.u8string();
    return std::string(text.begin(), text.end());
}

}  // namespace

TEST_CASE("audition.preview hears the ticked steps and leaves the plan, the plans and the history as they were",
          "[protocol][audition][preview]") {
    Rig rig;
    rig.live.pump(10);
    const ConnectionId c = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string hash = submitThree(rig.harness, c);
    const std::string statusBefore = canonical(rig.harness.ok(c, "plan.status", previewOf(hash)));
    const std::string listBefore = canonical(rig.harness.ok(c, "plan.list"));
    const std::string inspectBefore = canonical(rig.harness.ok(c, "session.inspect"));
    const std::size_t mark = rig.harness.events(watcher).size();
    const auto allocations = rt::allocationViolations();

    const Value heard = rig.harness.ok(c, "audition.preview", previewOf(hash, indexes({2, 0})));
    CHECK(at(heard, "heard").asString() == "preview");
    CHECK(at(heard, "plan").asString() == hash);
    CHECK(canonical(at(heard, "steps")) == "[0,2]");
    rig.live.pump(30);
    CHECK(rig.live.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);  // the preview is live
    CHECK(rt::allocationViolations() == allocations);

    const Value status = rig.harness.ok(c, "plan.status", previewOf(hash));
    CHECK(canonical(status) == statusBefore);
    CHECK(at(status, "state").asString() == "validated");
    CHECK(status.find("proposalBranch") == nullptr);
    CHECK(status.find("approvedBy") == nullptr);
    CHECK(canonical(rig.harness.ok(c, "plan.list")) == listBefore);
    const Value inspect = rig.harness.ok(c, "session.inspect");
    CHECK(at(inspect, "heard").asString() == "preview");
    for (const char* key : {"revision", "documentHash", "revisions", "branches"}) {
        INFO(key);
        CHECK(canonical(at(inspect, key)) == canonical(at(json::parse(inspectBefore), key)));
    }

    const auto events = rig.harness.events(watcher);
    CHECK(typesOf(events, mark) == std::vector<std::string>{"audition.changed"});
    const Value& changed = events.back();
    CHECK(at(changed, "heard").asString() == "preview");
    CHECK(at(changed, "plan").asString() == hash);
    CHECK(canonical(at(changed, "steps")) == "[0,2]");

    // The same preview again changes nothing; other steps are a change.
    rig.harness.ok(c, "audition.preview", previewOf(hash, indexes({0, 2})));
    CHECK(rig.harness.events(watcher).size() == events.size());
    CHECK(canonical(at(rig.harness.ok(c, "audition.preview", previewOf(hash)), "steps")) == "[0,1,2]");
    CHECK(typesOf(rig.harness.events(watcher), events.size()) == std::vector<std::string>{"audition.changed"});

    // Hearing main ends it; the session is as it was.
    CHECK(at(rig.harness.ok(c, "audition.hear", side("main")), "heard").asString() == "main");
    CHECK(canonical(rig.harness.ok(c, "session.inspect")) == inspectBefore);
    CHECK(canonical(rig.harness.ok(c, "plan.status", previewOf(hash))) == statusBefore);
    CHECK(rig.media.session.history().branches().empty());
    rig.live.pump(30);
    CHECK(rig.live.engine.slots().count(playback::trackSlotKey("trk_c")) == 0);
}

TEST_CASE("a plan preview ends with its connection, and with the plan's approval or rejection",
          "[protocol][audition][preview]") {
    Rig rig;
    const ConnectionId c = rig.harness.authed();
    const ConnectionId other = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string hash = submitThree(rig.harness, c);
    std::size_t mark = rig.harness.events(watcher).size();

    SECTION("the starting connection closes; another connection's close does not end it") {
        rig.harness.ok(c, "audition.preview", previewOf(hash, indexes({0})));
        rig.harness.transport.disconnect(other);
        rig.harness.server.pump();
        CHECK(rig.auditioner.previewed().has_value());
        CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"preview"});
        rig.harness.transport.disconnect(c);
        rig.harness.server.pump();
        CHECK_FALSE(rig.auditioner.previewed().has_value());
        CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"main"});
        const ConnectionId again = rig.harness.authed();
        CHECK(at(rig.harness.ok(again, "session.inspect"), "heard").asString() == "main");
        CHECK(at(rig.harness.ok(again, "plan.status", previewOf(hash)), "state").asString() == "validated");
    }
    SECTION("plan.approve") {
        rig.harness.ok(c, "audition.preview", previewOf(hash, indexes({0})));
        rig.harness.ok(other, "plan.approve", previewOf(hash));
        CHECK_FALSE(rig.auditioner.previewed().has_value());
        CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"preview", "main"});
    }
    SECTION("plan.approve with steps") {
        rig.harness.ok(c, "audition.preview", previewOf(hash, indexes({0})));
        rig.harness.ok(c, "plan.approve", previewOf(hash, indexes({0, 2})));
        CHECK_FALSE(rig.auditioner.previewed().has_value());
        CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"preview", "main"});
    }
    SECTION("plan.reject") {
        rig.harness.ok(c, "audition.preview", previewOf(hash));
        rig.harness.ok(c, "plan.reject", previewOf(hash));
        CHECK_FALSE(rig.auditioner.previewed().has_value());
        CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"preview", "main"});
    }
    SECTION("a refused approval leaves it heard") {
        rig.harness.ok(c, "audition.preview", previewOf(hash));
        CHECK(errorCode(rig.harness.call(c, "plan.approve", previewOf(hash, indexes({7})))) == "invalid_params");
        CHECK(rig.auditioner.previewed().has_value());
    }
}

TEST_CASE("a plan preview ends with session.open", "[protocol][audition][preview][session]") {
    protocol::testing::TempDir dir;
    const std::filesystem::path bundle = dir.bundle();
    (void)session::Session::create(bundle, model::Document::create("Other", 48'000), "tester", "t");
    std::optional<session::Session> opened;
    AuditionerPort* portOf = nullptr;
    Rig rig(live_rig::testOptions(), [&](ServerOptions& options) {
        options.openSession = [&](const std::filesystem::path& path) -> session::Session& {
            opened.emplace(session::Session::open(path));
            portOf->unbind(*opened);  // the engine host rebinds its port here
            return *opened;
        };
    });
    portOf = &rig.port;
    const ConnectionId c = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string hash = submitThree(rig.harness, c);
    rig.harness.ok(c, "audition.preview", previewOf(hash));
    std::size_t mark = rig.harness.events(watcher).size();

    rig.harness.ok(c, "session.open", Value(Object{{"path", Value(utf8(bundle))}}));
    CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"main"});
    CHECK(at(rig.harness.ok(c, "session.inspect"), "heard").asString() == "main");
}

TEST_CASE("a plan preview ends with session.create", "[protocol][audition][preview][session]") {
    protocol::testing::TempDir dir;
    const std::filesystem::path target = dir.bundle().parent_path() / "Fresh.siann";
    std::optional<session::Session> created;
    AuditionerPort* portOf = nullptr;
    Rig rig(live_rig::testOptions(), [&](ServerOptions& options) {
        options.createSession = [&](const std::filesystem::path& path, const std::string& name,
                                    std::int64_t rate) -> session::Session& {
            created.emplace(session::Session::create(path, model::Document::create(name, rate), "tester", "t"));
            portOf->unbind(*created);  // the engine host rebinds its port here
            return *created;
        };
    });
    portOf = &rig.port;
    const ConnectionId c = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string hash = submitThree(rig.harness, c);
    rig.harness.ok(c, "audition.preview", previewOf(hash));
    std::size_t mark = rig.harness.events(watcher).size();

    rig.harness.ok(c, "session.create", Value(Object{{"path", Value(utf8(target))}}));
    CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"main"});
    CHECK(at(rig.harness.ok(c, "session.inspect"), "heard").asString() == "main");
}

TEST_CASE("audition.preview refusals change nothing and carry their data", "[protocol][audition][preview]") {
    Rig rig;
    const ConnectionId c = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string hash = submitThree(rig.harness, c);
    const std::size_t mark = rig.harness.events(watcher).size();

    CHECK(errorCode(rig.harness.call(c, "audition.preview", previewOf("sha256:" + std::string(64, '0')))) ==
          "not_found");
    CHECK(errorCode(rig.harness.call(c, "audition.preview", Value(Object{}))) == "invalid_params");
    for (const Value& steps : {Value(Array{}), Value(indexes({0, 0})), Value(indexes({3})), Value(indexes({-1})),
                               Value(Array{Value(0.5)}), Value(Array{Value("0")}), Value("0")}) {
        INFO(canonical(steps));
        CHECK(errorCode(rig.harness.call(c, "audition.preview",
                                         Value(Object{{"plan", Value(hash)}, {"steps", steps}}))) == "invalid_params");
    }
    CHECK(errorCode(rig.harness.call(c, "audition.preview",
                                     Value(Object{{"plan", Value(hash)}, {"side", Value("main")}}))) ==
          "invalid_params");

    // A clip on trk_c without the step that adds trk_c.
    const Value dependency = rig.harness.call(c, "audition.preview", previewOf(hash, indexes({1, 2})));
    INFO(canonical(dependency));
    const Value& error = at(dependency, "error");
    CHECK(at(error, "code").asString() == "audition_step_dependency");
    CHECK(at(error, "step").asNumber() == 1);
    CHECK(at(at(error, "data"), "step").asNumber() == 1);
    CHECK(at(at(error, "data"), "error").asString() == "not_found");

    // A plan that is no longer validated.
    const std::string other = at(rig.harness.ok(c, "plan.submit",
                                                Value(Object{{"steps", Value(Array{json::parse(
                                                                           R"({"op":"track.set_pan","trackId":"trk_b","pan":200})")})}})),
                                 "hash")
                                  .asString();
    rig.harness.ok(c, "plan.reject", previewOf(other));
    CHECK(errorCode(rig.harness.call(c, "audition.preview", previewOf(other))) == "invalid_state");

    // A stale plan: plan_stale with the plan and the changed entities.
    rig.harness.commit(c, Array{json::parse(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-1000})")});
    const Value stale = rig.harness.call(c, "audition.preview", previewOf(hash, indexes({0})));
    INFO(canonical(stale));
    CHECK(at(at(stale, "error"), "code").asString() == "plan_stale");
    CHECK(at(at(at(stale, "error"), "data"), "plan").asString() == hash);
    CHECK(canonical(at(at(at(stale, "error"), "data"), "changedEntities")) ==
          R"([{"change":"modified","ref":"track:trk_a"}])");

    CHECK_FALSE(rig.auditioner.previewed().has_value());
    for (const Value& event : rig.harness.events(watcher)) {
        CHECK(at(event, "type").asString() != "audition.changed");
    }
    (void)mark;
}

TEST_CASE("a plan preview over the budget is audition_budget_exceeded", "[protocol][audition][preview]") {
    playback::PlaybackOptions options = live_rig::testOptions();
    options.auditionBudget.maxBytes = 0;
    Rig rig(options);
    const ConnectionId c = rig.harness.authed();
    const std::string hash = submitThree(rig.harness, c);
    const Value response = rig.harness.call(c, "audition.preview", previewOf(hash, indexes({0, 1})));
    INFO(canonical(response));
    CHECK(at(at(response, "error"), "code").asString() == "audition_budget_exceeded");
    CHECK(at(at(at(response, "error"), "data"), "resource").asString() == "memory");
    CHECK_FALSE(rig.auditioner.previewed().has_value());
}

TEST_CASE("without an audition port audition.preview is audition_unavailable", "[protocol][audition][preview]") {
    protocol::testing::Fixture f;
    const ConnectionId c = f.authed();
    f.commit(c, Array{protocol::testing::trackAdd("trk_a")});
    const std::string hash =
        at(f.ok(c, "plan.submit",
                Value(Object{{"steps", Value(Array{json::parse(
                                           R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-600})")})}})),
           "hash")
            .asString();
    CHECK(errorCode(f.call(c, "audition.preview", previewOf(hash))) == "audition_unavailable");
    const Value capabilities = f.ok(c, "engine.capabilities");
    CHECK_FALSE(at(at(capabilities, "features"), "auditionPreview").asBool());
}

TEST_CASE("engine.capabilities lists audition.preview and features.auditionPreview with a port",
          "[protocol][audition][preview]") {
    Rig rig;
    const ConnectionId c = rig.harness.authed();
    const Value capabilities = rig.harness.ok(c, "engine.capabilities");
    CHECK(at(at(capabilities, "features"), "auditionPreview").asBool());
    bool listed = false;
    for (const Value& method : at(capabilities, "methods").asArray()) {
        listed = listed || method.asString() == "audition.preview";
    }
    CHECK(listed);
}

// Who may start a preview: the rule of approval (Scopes v0). audition_plan is a
// trusted tool; audition {side: main} stays propose, so an agent can end one.
TEST_CASE("audition_plan is scope_denied under propose and runs under trusted", "[protocol][audition][preview][mcp]") {
    SECTION("propose") {
        Rig rig;
        const ConnectionId c = rig.harness.authed();
        const std::string hash = submitThree(rig.harness, c);
        protocol::testing::McpAgent agent(rig.harness);
        agent.initialize("agent");
        CHECK(agent.error("audition_plan", previewOf(hash)) == "scope_denied");
        CHECK_FALSE(rig.auditioner.previewed().has_value());
        // Not cached: the same JSON-RPC id is answered by the scope check again.
        const auto first = agent.startTool(Value(99), "audition_plan", previewOf(hash));
        const auto second = agent.startTool(Value(99), "audition_plan", previewOf(hash));
        CHECK((*first)->body == (*second)->body);
        CHECK_FALSE(rig.auditioner.previewed().has_value());

        // A preview the user started: the propose agent can end it.
        rig.harness.ok(c, "audition.preview", previewOf(hash));
        CHECK(at(agent.ok("audition", side("main")), "heard").asString() == "main");
        CHECK_FALSE(rig.auditioner.previewed().has_value());
    }
    SECTION("trusted, and the MCP session ending ends the preview it started") {
        Rig rig(live_rig::testOptions(), [](ServerOptions& options) { options.mcpScope = protocol::McpScope::trusted; });
        const ConnectionId c = rig.harness.authed();
        const ConnectionId watcher = rig.harness.authed(true);
        const std::string hash = submitThree(rig.harness, c);
        protocol::testing::McpAgent agent(rig.harness);
        agent.initialize("agent");
        const Value heard = agent.ok("audition_plan", previewOf(hash, indexes({0, 2})));
        CHECK(at(heard, "heard").asString() == "preview");
        CHECK(canonical(at(heard, "steps")) == "[0,2]");
        REQUIRE(rig.auditioner.previewed().has_value());
        std::size_t mark = rig.harness.events(watcher).size();

        CHECK(agent.end().status == 204);
        rig.harness.server.pump();
        CHECK_FALSE(rig.auditioner.previewed().has_value());
        CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"main"});
    }
}

// A commit the engine host makes outside a request (a recording, an import)
// can make the previewed plan stale: the preview ends and the next pump says so.
TEST_CASE("a plan preview ended by a commit outside a request publishes audition.changed main",
          "[protocol][audition][preview]") {
    Rig rig;
    const ConnectionId c = rig.harness.authed();
    const ConnectionId watcher = rig.harness.authed(true);
    const std::string hash = submitThree(rig.harness, c);
    rig.harness.ok(c, "audition.preview", previewOf(hash, indexes({0, 2})));
    std::size_t mark = rig.harness.events(watcher).size();

    rig.media.session.commit({live_rig::cmd(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-1000})")},
                             "host", "t");
    rig.port.mainCommitted();
    REQUIRE_FALSE(rig.auditioner.previewed().has_value());
    rig.harness.server.pump();
    CHECK(heardChanges(rig.harness, watcher, mark) == std::vector<std::string>{"main"});
    rig.harness.server.pump();
    CHECK(heardChanges(rig.harness, watcher, mark).empty());
}
