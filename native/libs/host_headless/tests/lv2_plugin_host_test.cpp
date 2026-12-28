// Lv2PluginHost (m7-headless-host): LV2 through lilv implements PluginHost. The
// plugins are siann_test_plugin's LV2 build, hosted from the build tree
// (test_plugin/CMakeLists.txt), so nothing here skips. The checks shared with the
// CLAP, VST3 and AU hosts come from hosting_checks.hpp.

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <functional>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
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

}  // namespace

TEST_CASE("An LV2 scan reads the bundles' Turtle and never opens a plugin binary", "[lv2]") {
    const fs::path marker = fs::temp_directory_path() / ("siann-lv2-marker-" + std::to_string(::getpid()));
    fs::remove(marker);
    const ScopedEnvironment environment("SIANN_TEST_PLUGIN_MARKER", marker.string());
    Lv2PluginHost host;
    const fs::path root = fs::path(kBundle).parent_path();
    const auto found = host.scan({root.string()});
    const PluginDescriptor* single = nullptr;
    const PluginDescriptor* variants = nullptr;
    for (const auto& d : found) {
        CHECK(d.format == "lv2");
        if (fs::path(d.path) == fs::weakly_canonical(kBundle)) {
            single = &d;
        }
        if (fs::path(d.path) == fs::weakly_canonical(kVariants)) {
            variants = &d;
        }
    }
    REQUIRE(single != nullptr);
    CHECK(single->uid == kUri);  // alone in its bundle: known from the Turtle
    CHECK(single->name == "siann_test_plugin");
    REQUIRE(variants != nullptr);
    CHECK(variants->uid.empty());  // three plugins: the probe says which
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
    CHECK(uids == std::vector<std::string>{"urn:siann:test-plugin-instrument", "urn:siann:test-plugin-needs-feature",
                                           "urn:siann:test-plugin-wide"});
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
