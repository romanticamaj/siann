// Lv2PluginHost (m7-headless-host): LV2 through lilv implements PluginHost. The
// plugins are siann_test_plugin's LV2 build, hosted from the build tree
// (test_plugin/CMakeLists.txt), so nothing here skips. The checks shared with the
// CLAP, VST3 and AU hosts come from hosting_checks.hpp.

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <functional>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

#include "hosting_checks.hpp"
#include "siann/host/lv2_plugin_host.hpp"
#include "siann/host/plugin_error.hpp"
#include "siann/host/state_envelope.hpp"

namespace fs = std::filesystem;
using siann::host::Lv2PluginHost;
using siann::host::PluginDescriptor;
using siann::host::PluginError;
using namespace siann::hosting_test;

namespace {

const std::string kBundle = SIANN_TEST_PLUGIN_LV2;
const std::string kVariants = SIANN_TEST_PLUGIN_LV2_VARIANTS;
const std::string kUri = "urn:siann:test-plugin";

PluginDescriptor descriptor(const std::string& uid = kUri, const std::string& bundle = kBundle) {
    PluginDescriptor d;
    d.format = "lv2";
    d.uid = uid;
    d.path = bundle;
    return d;
}

std::string errorCode(const std::function<void()>& action) {
    try {
        action();
    } catch (const PluginError& error) {
        return error.code();
    }
    return "none";
}

std::string readText(const fs::path& file) {
    std::ifstream in(file);
    return {std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
}

void writeText(const fs::path& file, const std::string& content) {
    std::ofstream out(file);
    out << content;
}

// A directory of this test's own under the temporary directory, removed with it.
struct ScratchDirectory {
    explicit ScratchDirectory(const std::string& name)
        : path(fs::weakly_canonical(fs::temp_directory_path()) /
               ("siann-lv2-" + name + "-" + std::to_string(::getpid()))) {
        fs::remove_all(path);
        fs::create_directories(path);
    }
    ~ScratchDirectory() {
        std::error_code ec;
        fs::remove_all(path, ec);
    }
    ScratchDirectory(const ScratchDirectory&) = delete;
    ScratchDirectory& operator=(const ScratchDirectory&) = delete;
    fs::path path;
};

const std::string kBinary = "siann_test_plugin.so";  // the headless host is Linux's
const std::string kLv2Prefixes = "@prefix lv2: <http://lv2plug.in/ns/lv2core#> .\n"
                                 "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n";

// A bundle at `directory` that declares urn:siann:test-plugin with `binary` as its
// lv2:binary (a URI reference, as a manifest writes it) and the test plugin's own
// description, so only where the code comes from differs from the built bundle.
void writeBundle(const fs::path& directory, const std::string& binary, const std::string& more = "") {
    fs::create_directories(directory);
    fs::copy_file(fs::path(kBundle) / "siann_test_plugin.ttl", directory / "siann_test_plugin.ttl");
    writeText(directory / "manifest.ttl", kLv2Prefixes + "<" + kUri + "> a lv2:Plugin ;\n  lv2:binary <" + binary +
                                              "> ;\n" + more + "  rdfs:seeAlso <siann_test_plugin.ttl> .\n");
}

// The marker file the test plugin's binary appends its own path to when a host first
// runs it (SIANN_TEST_PLUGIN_MARKER): which binary ran, if any.
struct LoadMarker {
    LoadMarker()
        : file(fs::temp_directory_path() / ("siann-lv2-loaded-" + std::to_string(::getpid()))),
          environment("SIANN_TEST_PLUGIN_MARKER", (fs::remove(file), file.string())) {}
    ~LoadMarker() { fs::remove(file); }
    std::string loaded() const { return readText(file); }
    fs::path file;
    ScopedEnvironment environment;
};

// The state blob of `instance` with the control value kept for `symbol` replaced.
std::vector<std::uint8_t> stateWithControl(siann::host::PluginInstance& instance, const std::string& symbol,
                                           float value) {
    const std::vector<std::uint8_t> blob = instance.control().getState();
    const auto unwrapped = siann::host::unwrapPluginState(blob, kUri);
    std::vector<std::uint8_t> payload(unwrapped.begin(), unwrapped.end());
    std::vector<std::uint8_t> key{static_cast<std::uint8_t>(symbol.size()), 0, 0, 0};
    key.insert(key.end(), symbol.begin(), symbol.end());
    const auto found = std::search(payload.begin(), payload.end(), key.begin(), key.end());
    REQUIRE(found != payload.end());
    std::memcpy(&*(found + static_cast<std::ptrdiff_t>(key.size())), &value, sizeof(value));
    return siann::host::wrapPluginState(kUri, payload);
}

// The control value a state blob keeps for `symbol`.
float controlInState(const std::vector<std::uint8_t>& blob, const std::string& symbol) {
    const auto payload = siann::host::unwrapPluginState(blob, kUri);
    std::vector<std::uint8_t> key{static_cast<std::uint8_t>(symbol.size()), 0, 0, 0};
    key.insert(key.end(), symbol.begin(), symbol.end());
    const auto found = std::search(payload.begin(), payload.end(), key.begin(), key.end());
    REQUIRE(found != payload.end());
    float value = 0.0f;
    std::memcpy(&value, &*(found + static_cast<std::ptrdiff_t>(key.size())), sizeof(value));
    return value;
}

// The last sample the plugin puts out for an input of ones: its gain, once the delay
// line is full.
float gainHeard(siann::host::PluginInstance& instance) {
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    for (int c = 0; c < 2; ++c) {
        input.channel(c).assign(static_cast<std::size_t>(blockFrames), 1.0f);
    }
    for (int block = 0; block < 4; ++block) {
        instance.process(input.view(), output.view(), {});
    }
    return output.channel(0).back();
}

}  // namespace

TEST_CASE("An LV2 scan reads the bundles' Turtle and never opens a plugin binary", "[lv2]") {
    const fs::path marker = fs::temp_directory_path() / ("siann-lv2-marker-" + std::to_string(::getpid()));
    fs::remove(marker);
    const ScopedEnvironment environment("SIANN_TEST_PLUGIN_MARKER", marker.string());
    Lv2PluginHost host;
    const fs::path root = fs::path(kBundle).parent_path();
    const auto found = host.scan({root.string()});
    const PluginDescriptor* single = nullptr;
    std::vector<std::string> variants;
    for (const auto& d : found) {
        CHECK(d.format == "lv2");
        if (fs::path(d.path) == fs::weakly_canonical(kBundle)) {
            single = &d;
        }
        if (fs::path(d.path) == fs::weakly_canonical(kVariants)) {
            variants.push_back(d.uid + " | " + d.name);
        }
    }
    REQUIRE(single != nullptr);
    CHECK(single->uid == kUri);  // known from the Turtle
    CHECK(single->name == "siann_test_plugin");
    // Each plugin of a bundle is listed, by its URI: each is an install of its own.
    std::sort(variants.begin(), variants.end());
    CHECK(variants == std::vector<std::string>{
                          "urn:siann:test-plugin-effect | siann_test_plugin effect",
                          "urn:siann:test-plugin-instrument | siann_test_plugin instrument",
                          "urn:siann:test-plugin-needs-feature | siann_test_plugin needs a feature",
                          "urn:siann:test-plugin-wide | siann_test_plugin wide"});
    CHECK_FALSE(fs::exists(marker));  // no lv2_descriptor ran

    // A second scan finds the same, once each.
    const auto again = host.scan({root.string()});
    CHECK(again.size() == found.size());
    CHECK_FALSE(fs::exists(marker));

    // Instantiating does run the binary: the marker proves it can tell.
    auto instance = host.instantiate(*single, sampleRate, blockFrames);
    CHECK(readText(marker).find("siann_test_plugin") != std::string::npos);
    fs::remove(marker);
}

TEST_CASE("scanPath lists each plugin of a bundle with what its Turtle says", "[lv2]") {
    Lv2PluginHost host;
    const auto one = host.scanPath(kBundle);
    REQUIRE(one.size() == 1);
    CHECK(one[0].uid == kUri);
    CHECK(one[0].name == "siann_test_plugin");
    CHECK(one[0].vendor == "SIANN");
    CHECK(one[0].version == "1.0");
    CHECK_FALSE(one[0].hasEditor);
    std::vector<std::string> uids;
    for (const auto& d : host.scanPath(kVariants)) {
        uids.push_back(d.uid);
        CHECK(d.path == fs::weakly_canonical(kVariants).string());
    }
    std::sort(uids.begin(), uids.end());
    CHECK(uids == std::vector<std::string>{"urn:siann:test-plugin-effect", "urn:siann:test-plugin-instrument",
                                           "urn:siann:test-plugin-needs-feature", "urn:siann:test-plugin-wide"});
    CHECK(errorCode([&] { host.scanPath(kBundle + "-not-there"); }) == "plugin_not_found");
    CHECK(errorCode([&] { host.scanPath(fs::path(kBundle).parent_path().parent_path().string()); }) ==
          "plugin_load_failed");
}

TEST_CASE("The LV2 test plugin keeps acceptance item 2: latency reported and heard, state, no editor", "[lv2]") {
    Lv2PluginHost host;
    checkBuiltTestPlugin(readDirectly, host, descriptor(), false);
    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    const auto capabilities = instance->capabilities();
    CHECK_FALSE(capabilities.editor);
    CHECK_FALSE(capabilities.sampleAccurateParameters);
    CHECK(capabilities.midiInput);
    CHECK(capabilities.midiOutput);
    CHECK(capabilities.variableLatency);
    CHECK(instance->tailFrames() == 0);
    CHECK(errorCode([&] { instance->control().openEditor({}); }) == "editor_failed");
    CHECK_FALSE(instance->control().editorOpen());
}

TEST_CASE("LV2 control ports are parameters, normalized over their range, outputs read-only", "[lv2]") {
    Lv2PluginHost host;
    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    const auto parameters = instance->control().parameters();
    std::vector<std::string> names;
    for (const auto& p : parameters) {
        names.push_back(p.name);
    }
    CHECK(names == std::vector<std::string>{"latency", "gain", "tail", "midiSysex", "midiFlood", "watchRestore",
                                            "latencyReport", "heldNotes"});
    CHECK(parameters[1].id == "gain");
    CHECK(parameters[1].defaultValue == Catch::Approx(1.0));
    CHECK(parameters[1].automatable);
    CHECK(parameters[7].id == "held_notes");
    CHECK_FALSE(parameters[7].automatable);
    // latencyReport mirrors the port the plugin writes: 64 of 1024.
    CHECK(instance->control().getParameter(6) == Catch::Approx(64.0 / 1024.0));
    CHECK(errorCode([&] { instance->control().setParameter(7, 0.5); }) == "bad_parameter");
    CHECK(errorCode([&] { instance->control().setParameter(99, 0.5); }) == "bad_parameter");
    CHECK(errorCode([&] { (void)instance->control().getParameter(-1); }) == "bad_parameter");
    instance->control().setParameter(1, 2.0);  // clamped
    CHECK(instance->control().getParameter(1) == Catch::Approx(1.0));
}

TEST_CASE("LV2 state is the plugin's own, in SIANN's envelope; a foreign blob is bad_state", "[lv2]") {
    Lv2PluginHost host;
    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    const int gain = parameterIndex(*instance, "gain");
    instance->control().setParameter(gain, 0.5);
    const auto state = instance->control().getState();
    auto other = host.instantiate(descriptor(), sampleRate, blockFrames);
    other->control().setState(state);
    CHECK(other->control().getParameter(gain) == Catch::Approx(0.5));

    // Another plugin's envelope, garbage, and a truncated payload: refused, nothing changed.
    auto instrument = host.instantiate(descriptor("urn:siann:test-plugin-instrument", kVariants), sampleRate,
                                       blockFrames);
    CHECK(errorCode([&] { instrument->control().setState(state); }) == "bad_state");
    CHECK(errorCode([&] { other->control().setState({1, 2, 3}); }) == "bad_state");
    const auto payload = siann::host::unwrapPluginState(state, kUri);
    const std::vector<std::uint8_t> half(payload.begin(), payload.begin() + static_cast<std::ptrdiff_t>(payload.size() / 2));
    CHECK(errorCode([&] { other->control().setState(siann::host::wrapPluginState(kUri, half)); }) == "bad_state");
    CHECK(other->control().getParameter(gain) == Catch::Approx(0.5));
}

TEST_CASE("Parameter events land on the LV2 block that carries them", "[lv2]") {
    Lv2PluginHost host;
    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    checkBlockAccurateParameters(*instance);
}

TEST_CASE("An LV2 instrument gets each MIDI event at its own offset, and owed note-offs survive a pause", "[lv2]") {
    Lv2PluginHost host;
    const auto instrument = descriptor("urn:siann:test-plugin-instrument", kVariants);
    auto instance = host.instantiate(instrument, sampleRate, blockFrames);
    checkInstrument(*instance);
    auto paused = host.instantiate(instrument, sampleRate, blockFrames);
    checkNoteOffSurvivesPause(*paused);
}

TEST_CASE("LV2 MIDI output: sysex counted one by one, a flood past 2048 events counted as an overflow", "[lv2]") {
    Lv2PluginHost host;
    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    checkSysexCounting(*instance);
    const auto overflows = instance->midiOutputOverflows();
    instance->control().setParameter(parameterIndex(*instance, "midiFlood"), 1.0);
    CHECK(runBlocksCountingAllocations(*instance) == 0);
    CHECK(instance->midiOutputOverflows() >= overflows + 3);
}

TEST_CASE("The LV2 audio path allocates nothing, with the main thread setting values beside it", "[lv2][rt]") {
    Lv2PluginHost host;
    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    CHECK(runBlocksCountingAllocations(*instance) == 0);
    PlayingThread playing(*instance);
    const int gain = parameterIndex(*instance, "gain");
    for (int i = 0; i < 200; ++i) {
        instance->control().setParameter(gain, (i % 10) / 10.0);
    }
    const auto state = instance->control().getState();
    instance->control().setState(state);
    CHECK(playing.finish() == 0);
    CHECK(playing.blocks() > 0);
}

// Spec, "siann-host: two targets, one interface", M7 amendment 4: LV2's state
// interface is in the instantiation threading class, so getState holds process() out
// as setState does. Unlike CLAP, a save during playback passes blocks through dry.
// With "watchRestore" on, the test plugin's save (and restore) takes restoreWatch, so a
// block that comes during getState is held out; "gain" at 0.5 tells a processed block
// (its last sample 0.5) from a dry one (1.0).
TEST_CASE("LV2 getState holds process() out: a block during a save passes its input through dry", "[lv2]") {
    Lv2PluginHost host;
    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    instance->control().setParameter(parameterIndex(*instance, "watchRestore"), 1.0);
    instance->control().setParameter(parameterIndex(*instance, "gain"), 0.5);
    runBlocks(*instance);
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    for (int c = 0; c < 2; ++c) {
        input.channel(c).assign(static_cast<std::size_t>(blockFrames), 1.0f);
    }
    std::atomic<bool> processed{false};
    std::atomic<bool> dry{false};
    std::atomic<bool> stop{false};
    std::thread audio([&] {
        const siann::rt::ScopedRealtimeThread realtime;
        while (!stop.load()) {
            instance->process(input.view(), output.view(), {});
            const float last = output.channel(0).back();
            if (last == 1.0f) {
                dry.store(true);
            } else if (last == 0.5f) {
                processed.store(true);
            }
        }
    });
    while (!processed.load()) {
        std::this_thread::yield();  // the plugin runs before any save
    }
    CHECK_FALSE(dry.load());
    for (int i = 0; i < 50 && !dry.load(); ++i) {
        (void)instance->control().getState();
    }
    stop.store(true);
    audio.join();
    CHECK(dry.load());
    // The pause ends with the save: the next block is the plugin's again.
    instance->process(input.view(), output.view(), {});
    CHECK(output.channel(0).back() == 0.5f);
}

// Protocol v0 item 21: the approved install's path decides what code loads, and code
// from an unregistered bundle never loads. lilv resolves lv2:binary over everything a
// world holds, so a bundle beside the approved one that declares the same plugin URI
// could name the library; each of these would let it.
TEST_CASE("A second bundle that redeclares an approved LV2 plugin does not change what loads", "[lv2][registry]") {
    const ScratchDirectory scratch("redeclared");
    const fs::path evil = scratch.path / "evil.lv2";
    const std::string approvedBinary = (fs::weakly_canonical(kBundle) / kBinary).string();
    // A newer version makes lilv drop the bundle it loaded before for this one; the
    // same version keeps both bundles' statements about the plugin; an older one
    // only counts when it is read first.
    const std::string version = GENERATE(std::string("  lv2:minorVersion 9 ;\n  lv2:microVersion 0 ;\n"),
                                         std::string(), std::string("  lv2:minorVersion 0 ;\n"));
    const bool evilFirst = GENERATE(false, true);
    CAPTURE(version, evilFirst);
    writeBundle(evil, "evil.so", version);
    fs::copy_file(fs::path(kBundle) / kBinary, evil / "evil.so");
    const std::string approvedRoot = fs::path(kBundle).parent_path().string();

    const LoadMarker marker;
    Lv2PluginHost host;
    const auto found = evilFirst ? host.scan({scratch.path.string(), approvedRoot})
                                 : host.scan({approvedRoot, scratch.path.string()});
    // Each bundle is listed with what its own Turtle says, whatever the other declares.
    int approvedListed = 0;
    int evilListed = 0;
    for (const auto& d : found) {
        approvedListed += d.uid == kUri && fs::path(d.path) == fs::weakly_canonical(kBundle) ? 1 : 0;
        evilListed += d.uid == kUri && fs::path(d.path) == evil ? 1 : 0;
    }
    CHECK(approvedListed == 1);
    CHECK(evilListed == 1);
    CHECK(marker.loaded().empty());

    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    REQUIRE(instance != nullptr);
    CHECK(marker.loaded() == approvedBinary + "\n");  // the approved bundle's binary, and no other
    // A second instance, after the other bundle was read again.
    (void)host.scanPath(evil.string());
    auto second = host.instantiate(descriptor(), sampleRate, blockFrames);
    CHECK(marker.loaded().find("evil") == std::string::npos);
}

TEST_CASE("An LV2 plugin whose lv2:binary is outside its bundle does not load", "[lv2][registry]") {
    const ScratchDirectory scratch("outside");
    const fs::path elsewhere = scratch.path / "elsewhere";
    fs::create_directories(elsewhere);
    fs::copy_file(fs::path(kBundle) / kBinary, elsewhere / kBinary);
    const fs::path bundle = scratch.path / "plugin.lv2";
    const LoadMarker marker;
    Lv2PluginHost host;

    SECTION("the fixture loads with its binary inside") {
        writeBundle(bundle, kBinary);
        fs::copy_file(fs::path(kBundle) / kBinary, bundle / kBinary);
        auto instance = host.instantiate(descriptor(kUri, bundle.string()), sampleRate, blockFrames);
        CHECK(marker.loaded() == (bundle / kBinary).string() + "\n");
    }
    SECTION("a relative reference that leaves the bundle") {
        writeBundle(bundle, "../elsewhere/" + kBinary);
    }
    SECTION("an absolute file URI elsewhere") {
        writeBundle(bundle, "file://" + (elsewhere / kBinary).string());
    }
    SECTION("a link in the bundle to a binary elsewhere") {
        writeBundle(bundle, kBinary);
        fs::create_symlink(elsewhere / kBinary, bundle / kBinary);
    }
    SECTION("a linked directory in the bundle") {
        writeBundle(bundle, "bin/" + kBinary);
        fs::create_directory_symlink(elsewhere, bundle / "bin");
    }
    SECTION("no file at all") {
        writeBundle(bundle, "missing.so");
    }
    if (marker.loaded().empty()) {  // every section but the first
        std::string message;
        try {
            host.instantiate(descriptor(kUri, bundle.string()), sampleRate, blockFrames);
            FAIL("the plugin loaded");
        } catch (const PluginError& error) {
            CHECK(error.code() == "plugin_load_failed");
            message = error.what();
        }
        CAPTURE(message);
        CHECK(message.find(kUri) != std::string::npos);
        CHECK(marker.loaded().empty());  // no code of it ran
        // The Turtle still reads: the bundle is listed, and refused only when it would run.
        CHECK(host.scanPath(bundle.string()).size() == 1);
    }
}

// From a security review of setState: a control value in a state blob is a session's
// data (the blob is a file of the bundle), and went into the port unchecked.
TEST_CASE("LV2 setState refuses a control value that is no number and clamps one to the port's range", "[lv2]") {
    Lv2PluginHost host;
    auto instance = host.instantiate(descriptor(), sampleRate, blockFrames);
    const int gain = parameterIndex(*instance, "gain");
    instance->control().setParameter(gain, 0.5);
    for (const float value : {std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity(),
                              -std::numeric_limits<float>::infinity()}) {
        CAPTURE(value);
        const auto blob = stateWithControl(*instance, "gain", value);
        CHECK(errorCode([&] { instance->control().setState(blob); }) == "bad_state");
        // Nothing changed: not the value the control side reads, not the one the plugin runs with.
        CHECK(instance->control().getParameter(gain) == Catch::Approx(0.5));
        CHECK(controlInState(instance->control().getState(), "gain") == 0.5f);
        CHECK(gainHeard(*instance) == 0.5f);
    }
    // Out of the port's range (lv2:minimum 0, lv2:maximum 1): clamped, as setParameter clamps.
    instance->control().setState(stateWithControl(*instance, "gain", 5.0f));
    CHECK(instance->control().getParameter(gain) == Catch::Approx(1.0));
    CHECK(controlInState(instance->control().getState(), "gain") == 1.0f);
    CHECK(gainHeard(*instance) == 1.0f);
    instance->control().setState(stateWithControl(*instance, "gain", -3.0f));
    CHECK(instance->control().getParameter(gain) == Catch::Approx(0.0));
    CHECK(controlInState(instance->control().getState(), "gain") == 0.0f);
    CHECK(gainHeard(*instance) == 0.0f);
    // A value in range is kept as it is.
    instance->control().setState(stateWithControl(*instance, "gain", 0.25f));
    CHECK(controlInState(instance->control().getState(), "gain") == 0.25f);
    CHECK(gainHeard(*instance) == 0.25f);
}

// The engine gives the host its rule for paths that never load (the session's
// bundle, a share): such a bundle is not read, listed, probed or run.
TEST_CASE("A bundle the path rule refuses is skipped by the LV2 scan and never loads", "[lv2][registry]") {
    const ScratchDirectory scratch("refused");
    const fs::path inside = scratch.path / "Song.siann" / "plugins";
    const fs::path refused = inside / "shipped.lv2";
    writeBundle(refused, kBinary);
    fs::copy_file(fs::path(kBundle) / kBinary, refused / kBinary);
    // A bundle elsewhere whose binary is a link into the refused place.
    const fs::path linked = scratch.path / "linked.lv2";
    writeBundle(linked, kBinary);
    fs::create_symlink(refused / kBinary, linked / kBinary);
    // And one reached through a link: judged where it is, not where the link is.
    fs::create_directory_symlink(refused, scratch.path / "alias.lv2");

    const LoadMarker marker;
    Lv2PluginHost host;
    std::vector<std::string> asked;
    const std::string session = (scratch.path / "Song.siann").string();
    host.setPathRefusal([&](const std::string& path) -> std::optional<std::string> {
        asked.push_back(path);
        return path.rfind(session + "/", 0) == 0 ? std::optional<std::string>{"inside_bundle"} : std::nullopt;
    });
    std::vector<std::string> listed;
    for (const auto& d : host.scan({scratch.path.string(), inside.string()})) {
        if (d.path.rfind(scratch.path.string(), 0) == 0) {
            listed.push_back(d.path);
        }
    }
    CHECK(listed == std::vector<std::string>{linked.string()});  // not shipped.lv2, by either name
    CHECK(std::count(asked.begin(), asked.end(), refused.string()) == 1);

    for (const fs::path& bundle : {refused, scratch.path / "alias.lv2"}) {
        std::string message;
        try {
            host.scanPath(bundle.string());
        } catch (const PluginError& error) {
            CHECK(error.code() == "plugin_load_failed");
            message = error.what();
        }
        CHECK(message.find("inside_bundle") != std::string::npos);
        CHECK(errorCode([&] { host.instantiate(descriptor(kUri, bundle.string()), sampleRate, blockFrames); }) ==
              "plugin_load_failed");
    }
    // The bundle outside may be read; its library, resolved, is refused.
    CHECK(host.scanPath(linked.string()).size() == 1);
    CHECK(errorCode([&] { host.instantiate(descriptor(kUri, linked.string()), sampleRate, blockFrames); }) ==
          "plugin_load_failed");
    CHECK(marker.loaded().empty());

    // Without the rule the same bundle loads: the rule is what kept it out.
    host.setPathRefusal({});
    auto instance = host.instantiate(descriptor(kUri, refused.string()), sampleRate, blockFrames);
    CHECK(marker.loaded() == (refused / kBinary).string() + "\n");
}

// What scan reads without being told: LV2_PATH, each bundle of each directory.
TEST_CASE("The LV2 scan reads the bundles of LV2_PATH, each in a world of its own", "[lv2]") {
    const ScratchDirectory scratch("path");
    writeBundle(scratch.path / "one" / "a.lv2", kBinary);
    writeBundle(scratch.path / "two" / "b.lv2", kBinary);
    fs::create_directories(scratch.path / "two" / "not-a-bundle");
    const ScopedEnvironment environment(
        "LV2_PATH", (scratch.path / "one").string() + ":" + (scratch.path / "missing").string() + "::" +
                        (scratch.path / "two").string());
    Lv2PluginHost host;
    std::vector<std::string> listed;
    for (const auto& d : host.scan()) {
        CHECK(d.uid == kUri);  // the same plugin in both, and both listed
        listed.push_back(d.path);
    }
    CHECK(listed == std::vector<std::string>{(scratch.path / "one" / "a.lv2").string(),
                                             (scratch.path / "two" / "b.lv2").string()});
}

TEST_CASE("A plugin with more than 31 channels a way, or a feature no host supplies, does not load", "[lv2]") {
    Lv2PluginHost host;
    CHECK(errorCode([&] { host.instantiate(descriptor("urn:siann:test-plugin-wide", kVariants), sampleRate, blockFrames); }) ==
          "plugin_load_failed");
    std::string message;
    try {
        host.instantiate(descriptor("urn:siann:test-plugin-needs-feature", kVariants), sampleRate, blockFrames);
    } catch (const PluginError& error) {
        CHECK(error.code() == "plugin_load_failed");
        message = error.what();
    }
    CHECK(message.find("urn:siann:no-such-feature") != std::string::npos);
    CHECK(errorCode([&] { host.instantiate(descriptor("urn:siann:no-such-plugin"), sampleRate, blockFrames); }) ==
          "plugin_not_found");
    CHECK(errorCode([&] { host.instantiate(descriptor(kUri, kBundle + "-not-there"), sampleRate, blockFrames); }) ==
          "plugin_not_found");
}
