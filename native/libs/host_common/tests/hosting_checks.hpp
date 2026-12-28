#pragma once

// What the hosting tests share, whichever format carries the plugin. siann_test_plugin
// is a known delay, so latency is checked against audio, not only against a number.

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "siann/host/held_notes.hpp"
#include "siann/host/interfaces.hpp"
#include "siann/host/plugin_error.hpp"
#include "siann/rt/mpsc_queue.hpp"
#include "siann/rt/realtime_thread.hpp"

namespace siann::hosting_test {

inline constexpr std::int64_t sampleRate = 48'000;
inline constexpr int blockFrames = 256;
inline constexpr auto eventTimeout = std::chrono::seconds(5);
inline constexpr int longTailFrames = 12'000;  // the test plugin's quarter second, at sampleRate

// Runs the main thread's work, whatever that is for the format, until the predicate
// holds; false when eventTimeout came first.
using Pump = std::function<bool(const std::function<bool()>&)>;

// Sets an environment variable for the length of a scope. The test plugins read
// theirs when an instance is created.
class ScopedEnvironment {
public:
    ScopedEnvironment(const char* name, const std::string& value) : name_(name) { set(value.c_str()); }
    ~ScopedEnvironment() { set(""); }
    ScopedEnvironment(const ScopedEnvironment&) = delete;
    ScopedEnvironment& operator=(const ScopedEnvironment&) = delete;

private:
    void set(const char* value) {
#if defined(_WIN32)
        _putenv_s(name_, value);
#else
        setenv(name_, value, 1);
#endif
    }

    const char* name_;
};

// Owned planar audio and the view of it the core would pass.
class Audio {
public:
    Audio(int channels, int frames) : samples_(static_cast<std::size_t>(channels)) {
        for (auto& channel : samples_) {
            channel.assign(static_cast<std::size_t>(frames), 0.0f);
            pointers_.push_back(channel.data());
        }
        view_.channels = pointers_.data();
        view_.channelCount = channels;
        view_.frames = frames;
    }

    const host::AudioBufferView& view() const { return view_; }
    std::vector<float>& channel(int index) { return samples_[static_cast<std::size_t>(index)]; }

private:
    std::vector<std::vector<float>> samples_;
    std::vector<float*> pointers_;
    host::AudioBufferView view_;
};

struct DelayMeasurement {
    int frames = -1;  // of the impulse's first output sample, -1 when none came out
    float peak = 0.0f;
    std::uint64_t allocations = 0;
};

// Sends an impulse through on a realtime-marked thread, as the audio thread
// calls process(). Buffers exist before the thread starts: nothing allocates there.
inline DelayMeasurement measureDelay(host::PluginInstance& instance, int channels = 2) {
    Audio input(channels, blockFrames);
    Audio output(channels, blockFrames);
    DelayMeasurement result;
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        const auto before = rt::allocationViolations();
        for (int block = 0; block < 4; ++block) {
            for (int c = 0; c < channels; ++c) {
                input.channel(c)[0] = block == 0 ? 1.0f : 0.0f;
            }
            instance.process(input.view(), output.view(), {});
            for (int i = 0; i < blockFrames; ++i) {
                const float sample = std::abs(output.channel(channels - 1)[static_cast<std::size_t>(i)]);
                if (sample > result.peak) {
                    result.peak = sample;
                    result.frames = block * blockFrames + i;
                }
            }
        }
        result.allocations = rt::allocationViolations() - before;
    });
    audio.join();
    return result;
}

// m6c-sidechain: blocks of `main` and `key` (planar, one vector per channel, each
// keyedBlocks * blockFrames long; an empty `key` is no key) through
// processWithKey on a realtime-marked thread, into a stereo output. Every buffer
// exists before the thread starts, so the thread only copies.
inline constexpr int keyedBlocks = 8;

struct KeyedRun {
    std::vector<std::vector<float>> output;  // 2 channels, keyedBlocks * blockFrames
    std::uint64_t allocations = 0;
};

inline KeyedRun runKeyed(host::PluginInstance& instance, const std::vector<std::vector<float>>& main,
                         const std::vector<std::vector<float>>& key) {
    Audio input(static_cast<int>(main.size()), blockFrames);
    Audio keyAudio(std::max<int>(1, static_cast<int>(key.size())), blockFrames);
    Audio output(2, blockFrames);
    host::AudioBufferView keyView = keyAudio.view();
    keyView.channelCount = static_cast<int>(key.size());
    KeyedRun result;
    result.output.assign(2, std::vector<float>(static_cast<std::size_t>(keyedBlocks * blockFrames), 0.0f));
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        const auto before = rt::allocationViolations();
        const auto bytes = static_cast<std::size_t>(blockFrames) * sizeof(float);
        for (int block = 0; block < keyedBlocks; ++block) {
            const auto offset = static_cast<std::size_t>(block * blockFrames);
            for (std::size_t c = 0; c < main.size(); ++c) {
                std::memcpy(input.channel(static_cast<int>(c)).data(), main[c].data() + offset, bytes);
            }
            for (std::size_t c = 0; c < key.size(); ++c) {
                std::memcpy(keyAudio.channel(static_cast<int>(c)).data(), key[c].data() + offset, bytes);
            }
            instance.processWithKey(input.view(), keyView, output.view(), {});
            for (int c = 0; c < 2; ++c) {
                std::memcpy(result.output[static_cast<std::size_t>(c)].data() + offset, output.channel(c).data(),
                            bytes);
            }
        }
        result.allocations = rt::allocationViolations() - before;
    });
    audio.join();
    return result;
}

// Deterministic noise in [-0.5, 0.5), keyedBlocks * blockFrames long.
inline std::vector<float> keyedNoise(std::uint32_t seed) {
    std::vector<float> out(static_cast<std::size_t>(keyedBlocks * blockFrames));
    std::uint32_t state = seed * 2'654'435'761u + 1u;
    for (float& sample : out) {
        state = state * 1'664'525u + 1'013'904'223u;
        sample = static_cast<float>(state >> 8) / static_cast<float>(1u << 24) - 0.5f;
    }
    return out;
}

// m6c-sidechain: the test plugin's "sidechain" layout outputs main minus key,
// delayed by 64. `load` makes a fresh instance (the layout is set around it); a
// keyed slot's owner then calls setSidechainEnabled(true), as these blocks do.
// A key equal to the main input nulls; without a key the main input passes; a mono
// main view does not shift the key (by port: the main port gets {noise, silence},
// the key port {noise, noise}, so the right output is minus the noise).
inline void checkSidechain(const std::function<std::unique_ptr<host::PluginInstance>()>& load) {
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "sidechain");
    constexpr std::size_t latency = 64;
    const auto delayed = [](const std::vector<float>& signal, std::size_t frame) {
        return frame < latency ? 0.0f : signal[frame - latency];
    };
    const std::vector<std::vector<float>> main{keyedNoise(11), keyedNoise(12)};
    {
        auto instance = load();
        CHECK(instance->capabilities().sidechain);
        instance->control().setSidechainEnabled(true);
        CHECK(instance->sidechainChannels() == 2);
        CHECK(instance->latencyFrames() == static_cast<int>(latency));
        const KeyedRun run = runKeyed(*instance, main, main);
        bool silent = true;
        for (const auto& channel : run.output) {
            silent = silent && std::all_of(channel.begin(), channel.end(), [](float s) { return s == 0.0f; });
        }
        CHECK(silent);
        CHECK(run.allocations == 0);
    }
    {
        auto instance = load();
        const KeyedRun run = runKeyed(*instance, main, {});
        bool passed = true;
        for (std::size_t c = 0; c < 2; ++c) {
            for (std::size_t i = 0; i < run.output[c].size(); ++i) {
                passed = passed && run.output[c][i] == delayed(main[c], i);
            }
        }
        CHECK(passed);
    }
    {
        auto instance = load();
        instance->control().setSidechainEnabled(true);
        const KeyedRun run = runKeyed(*instance, {main[0]}, {main[0], main[0]});
        bool mapped = true;
        for (std::size_t i = 0; i < main[0].size(); ++i) {
            mapped = mapped && run.output[0][i] == 0.0f && run.output[1][i] == -delayed(main[0], i);
        }
        CHECK(mapped);
        CHECK(run.allocations == 0);
    }
}

// m6c-sidechain: the test plugin's "sidechainMono" layout has a mono sidechain
// port, subtracted from both channels: the port takes the mean of the key's left
// and right, so the output is main minus that mean, delayed by 64.
inline void checkMonoSidechain(const std::function<std::unique_ptr<host::PluginInstance>()>& load) {
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "sidechainMono");
    constexpr std::size_t latency = 64;
    const auto delayed = [](const std::vector<float>& signal, std::size_t frame) {
        return frame < latency ? 0.0f : signal[frame - latency];
    };
    auto instance = load();
    CHECK(instance->capabilities().sidechain);
    instance->control().setSidechainEnabled(true);
    CHECK(instance->sidechainChannels() == 1);
    const std::vector<std::vector<float>> main{keyedNoise(6), keyedNoise(7)};
    const std::vector<float> left = keyedNoise(8);
    const std::vector<float> right = keyedNoise(9);
    std::vector<float> mean(left.size());
    for (std::size_t i = 0; i < left.size(); ++i) {
        mean[i] = (left[i] + right[i]) * 0.5f;
    }
    const KeyedRun run = runKeyed(*instance, main, {left, right});
    bool meaned = true;
    for (std::size_t c = 0; c < 2; ++c) {
        for (std::size_t i = 0; i < mean.size(); ++i) {
            meaned = meaned && run.output[c][i] == delayed(main[c], i) - delayed(mean, i);
        }
    }
    CHECK(meaned);
    CHECK(run.allocations == 0);
    // A mono key goes to the port as it is.
    auto second = load();
    second->control().setSidechainEnabled(true);
    const KeyedRun one = runKeyed(*second, main, {left});
    bool direct = true;
    for (std::size_t c = 0; c < 2; ++c) {
        for (std::size_t i = 0; i < left.size(); ++i) {
            direct = direct && one.output[c][i] == delayed(main[c], i) - delayed(left, i);
        }
    }
    CHECK(direct);
}

// Silence through the plugin, so a plugin whose processor learns parameters from
// process() has seen them.
inline void runBlocks(host::PluginInstance& instance) {
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        for (int block = 0; block < 4; ++block) {
            instance.process(input.view(), output.view(), {});
        }
    });
    audio.join();
}

// runBlocks, and what was allocated through operator new on that realtime thread.
inline std::uint64_t runBlocksCountingAllocations(host::PluginInstance& instance) {
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    std::uint64_t allocations = 1;
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        const auto before = rt::allocationViolations();
        for (int block = 0; block < 4; ++block) {
            instance.process(input.view(), output.view(), {});
        }
        allocations = rt::allocationViolations() - before;
    });
    audio.join();
    return allocations;
}

inline int parameterIndex(host::PluginInstance& instance, const std::string& name);

// midiOutputSysex (ADR-0018, Amendment 3) against siann_test_plugin, in whichever
// format the instance is: "midiSysex" adds one sysex of more than 8 data bytes (one
// JUCE's MidiMessage stores on the heap) to every block's output. The counter rises
// by one a block, it is no overflow, and SIANN's side allocates nothing; what JUCE's
// wrappers allocate for it goes through malloc, the accepted class, which the guard
// does not count.
inline void checkSysexCounting(host::PluginInstance& instance) {
    runBlocks(instance);
    CHECK(instance.midiOutputSysex() == 0);
    const std::uint64_t overflows = instance.midiOutputOverflows();

    const int sysex = parameterIndex(instance, "midiSysex");
    instance.control().setParameter(sysex, 1.0);
    CHECK(runBlocksCountingAllocations(instance) == 0);  // four blocks; the first takes the value
    const std::uint64_t counted = instance.midiOutputSysex();
    CHECK(counted >= 3);
    CHECK(counted <= 4);
    CHECK(runBlocksCountingAllocations(instance) == 0);
    CHECK(instance.midiOutputSysex() == counted + 4);
    CHECK(instance.midiOutputOverflows() == overflows);

    instance.control().setParameter(sysex, 0.0);
    runBlocks(instance);
    const std::uint64_t after = instance.midiOutputSysex();
    runBlocks(instance);
    CHECK(instance.midiOutputSysex() == after);
    CHECK(instance.midiOutputOverflows() == overflows);
}

// What the audio thread gets from tailFrames().
inline int tailFramesOnAudioThread(host::PluginInstance& instance) {
    int frames = -1;
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        frames = instance.tailFrames();
    });
    audio.join();
    return frames;
}

inline int parameterIndex(host::PluginInstance& instance, const std::string& name) {
    const auto parameters = instance.control().parameters();
    for (std::size_t i = 0; i < parameters.size(); ++i) {
        if (parameters[i].name == name) {
            return static_cast<int>(i);
        }
    }
    FAIL("the plugin has no parameter named " << name);
    return -1;
}

inline bool displayAvailable() {
#if defined(__linux__)
    return std::getenv("DISPLAY") != nullptr;
#else
    return true;
#endif
}

// The latency the plugin reports through the event sink next, or -1 on timeout.
inline int nextReportedLatency(const Pump& pump, rt::MpscQueue<host::PluginEvent>& events) {
    int reported = -1;
    pump([&] {
        host::PluginEvent event;
        while (events.pop(event)) {
            if (event.kind == host::PluginEvent::Kind::latencyChanged) {
                reported = event.latencyFrames;
            }
        }
        return reported >= 0;
    });
    return reported;
}

// The audio thread at full speed beside the main thread, with what it may meet
// there. The test ends the loop itself: process() is only ever called from here.
// Like a driver, it tells the instance blocks are coming, and when they stop.
class PlayingThread {
public:
    explicit PlayingThread(host::PluginInstance& instance)
        : instance_(instance), input_(2, blockFrames), output_(2, blockFrames), thread_([this, &instance] {
              const rt::ScopedRealtimeThread realtime;
              const auto before = rt::allocationViolations();
              while (!stop_.load()) {
                  instance.process(input_.view(), output_.view(), {});
                  blocks_.fetch_add(1);
              }
              allocations_.store(rt::allocationViolations() - before);
          }) {
        instance.setBlocksComing(true);
    }
    ~PlayingThread() { finish(); }

    std::uint64_t blocks() const { return blocks_.load(); }
    // Stops the thread, then says how often it allocated.
    std::uint64_t finish() {
        stop_.store(true);
        if (thread_.joinable()) {
            thread_.join();
            instance_.setBlocksComing(false);
        }
        return allocations_.load();
    }

private:
    host::PluginInstance& instance_;
    Audio input_;
    Audio output_;
    std::atomic<bool> stop_{false};
    std::atomic<std::uint64_t> blocks_{0};
    std::atomic<std::uint64_t> allocations_{0};
    std::thread thread_;
};

// Acceptance item 2 against siann_test_plugin, in whichever format the descriptor
// names: a runtime latency change, reported and heard; state that really moves a
// default instance; and the editor, where the descriptor says there is one.
// `checkTail` is false for a format without a tail report (LV2): its "tail" is state only.
inline void checkBuiltTestPlugin(const Pump& pump, host::PluginHost& host, const host::PluginDescriptor& descriptor,
                                 bool checkTail = true) {
    rt::MpscQueue<host::PluginEvent> events(64);
    auto instance = host.instantiate(descriptor, sampleRate, blockFrames);
    instance->control().setEventSink([&](const host::PluginEvent& event) { events.push(event); });
    const int gain = parameterIndex(*instance, "gain");
    const int latency = parameterIndex(*instance, "latency");
    CHECK(instance->latencyFrames() == 64);
    CHECK(measureDelay(*instance).frames == 64);

    instance->control().setParameter(latency, 1.0);
    CHECK(nextReportedLatency(pump, events) == 512);
    CHECK(instance->latencyFrames() == 512);
    CHECK(instance->tailFrames() == (checkTail ? longTailFrames : 0));
    CHECK(measureDelay(*instance).frames == 512);

    instance->control().setParameter(gain, 0.25);
    instance->control().setParameter(parameterIndex(*instance, "tail"), 1.0);  // state; no latency change
    const auto state = instance->control().getState();
    auto restored = host.instantiate(descriptor, sampleRate, blockFrames);
    CHECK(restored->control().getParameter(gain) == Catch::Approx(1.0));
    CHECK(restored->control().getParameter(latency) == Catch::Approx(0.0));
    CHECK(restored->latencyFrames() == 64);
    CHECK(restored->tailFrames() == 0);
    restored->control().setState(state);
    // On return: setState's own tail read. A hosted VST3's controller also reports
    // a restart here, which reads it again; a hosted AU reports nothing
    // synchronously, so on macOS this line stands on that read alone.
    CHECK(restored->tailFrames() == (checkTail ? longTailFrames : 0));
    CHECK(restored->control().getParameter(gain) == Catch::Approx(0.25));
    CHECK(restored->control().getParameter(latency) == Catch::Approx(1.0));
    REQUIRE(pump([&] { return restored->latencyFrames() == 512; }));
    const auto delayed = measureDelay(*restored);
    CHECK(delayed.frames == 512);
    CHECK(delayed.peak == Catch::Approx(0.25f));

    if (descriptor.hasEditor && displayAvailable()) {
        restored->control().openEditor({});
        CHECK(restored->control().editorOpen());
        CHECK(restored->control().editorNativeHandle() != 0);
        restored->control().closeEditor();
        CHECK_FALSE(restored->control().editorOpen());
        CHECK(restored->control().editorNativeHandle() == 0);
    }
    instance->control().setEventSink(nullptr);
}

// m6a-precision (architecture spec, "Precision contract", M6a amendments 3): a
// VST3 or AU hosted through JUCE takes a block's parameterValue events before
// processBlock, the last one per parameter winning, so the value is heard from
// the block's first sample: block-accurate. Measured on siann_test_plugin's
// "gain" (0 to 1) with a DC input past the delay line's warm-up; the test plugin
// applies "gain" to its delayed output, so the output sample shows the gain of
// its own block. Allocations are counted per block: none anywhere, except that
// the first block delivering a value may hold `firstDeliveryAllocations` of the
// plugin's own (see the AU test).
inline void checkBlockAccurateParameters(host::PluginInstance& instance, std::uint64_t firstDeliveryAllocations = 0) {
    CHECK_FALSE(instance.capabilities().sampleAccurateParameters);
    const int gainIndex = parameterIndex(instance, "gain");
    const auto gain = static_cast<std::uint32_t>(gainIndex);
    instance.control().setParameter(gainIndex, 1.0);
    const auto kind = host::BlockEventKind::parameterValue;
    const std::vector<host::BlockEvent> one{{100, kind, gain, 0, 0.25}};
    const std::vector<host::BlockEvent> two{{10, kind, gain, 0, 0.75}, {200, kind, gain, 0, 0.5}};
    const std::vector<host::BlockEvent> none;
    // Warm-up, one event at 100, a block without events, two events, a block without.
    const std::vector<const std::vector<host::BlockEvent>*> plan{&none, &none, &none, &one, &none, &two, &none};
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    for (int c = 0; c < 2; ++c) {
        input.channel(c).assign(static_cast<std::size_t>(blockFrames), 1.0f);
    }
    std::vector<std::vector<float>> heard(plan.size(), std::vector<float>(static_cast<std::size_t>(blockFrames)));
    constexpr std::size_t firstDelivery = 3;
    std::vector<std::uint64_t> allocations(plan.size(), 1);
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        for (std::size_t b = 0; b < plan.size(); ++b) {
            const auto before = rt::allocationViolations();
            instance.process(input.view(), output.view(), {plan[b]->data(), plan[b]->size()});
            allocations[b] = rt::allocationViolations() - before;
            std::copy(output.channel(0).begin(), output.channel(0).end(), heard[b].begin());
        }
    });
    audio.join();
    for (std::size_t b = 0; b < allocations.size(); ++b) {
        INFO("block " << b);
        CHECK(allocations[b] <= (b == firstDelivery ? firstDeliveryAllocations : 0));
    }
    const auto blockIs = [&](std::size_t block, float expected) {
        for (std::size_t i = 0; i < heard[block].size(); ++i) {
            if (heard[block][i] != Catch::Approx(expected)) {
                FAIL("block " << block << " sample " << i << ": " << heard[block][i] << " is not " << expected);
            }
        }
    };
    blockIs(2, 1.0f);   // settled at the main thread's 1.0
    blockIs(3, 0.25f);  // from the block's first sample: not at 100, not a block later
    blockIs(4, 0.25f);
    blockIs(5, 0.5f);   // the last of two events for one parameter
    blockIs(6, 0.5f);
    // The control side reads the automated value, and a main-thread set still wins after it.
    CHECK(instance.control().getParameter(gainIndex) == Catch::Approx(0.5));
    instance.control().setParameter(gainIndex, 0.75);
    CHECK(instance.control().getParameter(gainIndex) == Catch::Approx(0.75));
}

// m6b-midi-graph (architecture spec, "siann-host: two targets, one interface"): an
// instrument gets each MIDI event of a block at its own offset. siann_test_plugin's
// instrument build adds 1 to its input at the sample of each note-on and has no
// latency, so its output is a map of the note-ons; "heldNotes" (0 to 2048, here
// normalized) counts the keys that are down. Nothing of SIANN's allocates on the way.
inline double heldNotes(host::PluginInstance& instance) {
    return std::round(instance.control().getParameter(parameterIndex(instance, "heldNotes")) *
                      static_cast<double>(host::HeldNotes::kKeys));
}

// For a format whose values are read as they are: no main thread's work to wait for.
inline bool readDirectly(const std::function<bool()>& predicate) {
    return predicate();
}

// `parameterAllocations` is what the plugin itself may allocate in the run with the
// parameter event (the first set from a thread; see the AU tests).
inline void checkInstrument(host::PluginInstance& instance, const Pump& pump = readDirectly,
                            std::uint64_t parameterAllocations = 0) {
    CHECK(instance.capabilities().midiInput);
    CHECK(instance.latencyFrames() == 0);
    const auto gain = static_cast<std::uint32_t>(parameterIndex(instance, "gain"));
    const auto value = host::BlockEventKind::parameterValue;
    const std::vector<host::BlockEvent> none;
    // Note-ons at the block's ends and in the middle, two on one sample, among the
    // messages that are none; a velocity 0 note-on and a note-off end their keys.
    const std::vector<host::BlockEvent> notes{host::midiEvent(0, 0x90, 60, 100),  host::midiEvent(1, 0xB0, 1, 64),
                                              host::midiEvent(17, 0x93, 61, 1),   host::midiEvent(100, 0x90, 62, 90),
                                              host::midiEvent(100, 0x90, 63, 90), host::midiEvent(120, 0x90, 60, 0),
                                              host::midiEvent(130, 0xE0, 0, 64),  host::midiEvent(140, 0xC0, 3, 0),
                                              host::midiEvent(150, 0xD0, 9, 0),   host::midiEvent(160, 0xA0, 62, 5),
                                              host::midiEvent(200, 0x83, 61, 64), host::midiEvent(blockFrames - 1, 0x9F, 127, 127)};
    const std::vector<float> heardNotes = [&] {
        std::vector<float> out(static_cast<std::size_t>(blockFrames), 0.0f);
        out[0] = out[17] = out[static_cast<std::size_t>(blockFrames - 1)] = 1.0f;
        out[100] = 2.0f;
        return out;
    }();
    // A parameter event before a note: both arrive.
    const std::vector<host::BlockEvent> mixed{{0, value, gain, 0, 0.5}, host::midiEvent(40, 0x80, 62, 0),
                                              host::midiEvent(50, 0x90, 10, 1)};
    const std::vector<host::BlockEvent> offs{host::midiEvent(3, 0x80, 63, 0), host::midiEvent(3, 0x8F, 127, 0),
                                             host::midiEvent(3, 0x80, 10, 0)};
    // The most a block carries, all on the last sample: 1024 notes on and off.
    const std::vector<host::BlockEvent> full = [] {
        std::vector<host::BlockEvent> out;
        for (int i = 0; i < host::kMaxBlockOutputEvents / 2; ++i) {
            const auto key = static_cast<std::uint8_t>(i % 128);
            const auto channel = static_cast<std::uint8_t>(i / 128);
            out.push_back(host::midiEvent(blockFrames - 1, static_cast<std::uint8_t>(0x90 | channel), key, 1));
        }
        for (int i = 0; i < host::kMaxBlockOutputEvents / 2; ++i) {
            const auto key = static_cast<std::uint8_t>(i % 128);
            const auto channel = static_cast<std::uint8_t>(i / 128);
            out.push_back(host::midiEvent(blockFrames - 1, static_cast<std::uint8_t>(0x80 | channel), key, 0));
        }
        return out;
    }();
    const std::vector<const std::vector<host::BlockEvent>*> plan{&none, &notes, &none, &mixed, &offs, &full, &none};
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    std::vector<std::vector<float>> heard(plan.size(), std::vector<float>(static_cast<std::size_t>(blockFrames)));
    const auto run = [&](std::size_t from, std::size_t to, std::uint64_t allowed = 0) {
        std::uint64_t allocations = allowed + 1;
        std::thread audio([&] {
            const rt::ScopedRealtimeThread realtime;
            const auto before = rt::allocationViolations();
            for (std::size_t b = from; b < to; ++b) {
                instance.process(input.view(), output.view(), {plan[b]->data(), plan[b]->size()});
                std::copy(output.channel(1).begin(), output.channel(1).end(), heard[b].begin());
            }
            allocations = rt::allocationViolations() - before;
        });
        audio.join();
        CHECK(allocations <= allowed);
    };
    const auto holds = [&](double keys) {
        const bool held = pump([&] { return heldNotes(instance) == keys; });
        INFO("held " << heldNotes(instance) << ", not " << keys);
        CHECK(held);
    };
    const std::vector<float> silence(static_cast<std::size_t>(blockFrames), 0.0f);
    run(0, 3);
    CHECK(heard[0] == silence);
    CHECK(heard[1] == heardNotes);
    CHECK(heard[2] == silence);
    holds(3.0);  // 62, 63 and the last one
    run(3, 4, parameterAllocations);
    CHECK(heard[3][50] == 0.5f);  // the gain of its own block
    CHECK(std::count(heard[3].begin(), heard[3].end(), 0.0f) == blockFrames - 1);
    holds(3.0);
    run(4, 7);
    CHECK(heard[4] == silence);
    CHECK(heard[5][static_cast<std::size_t>(blockFrames - 1)] == 512.0f);  // 1024 notes at gain 0.5
    holds(0.0);
}

// The note-off of a block the plugin is held out of (a setState) is not lost: it goes
// with the next block. A restore takes restartWatch with "watchRestore" on, and a block
// it holds out passes its input through dry, which "gain" at 0.5 tells from a processed
// one.
inline void checkNoteOffSurvivesPause(host::PluginInstance& instance, const Pump& pump = readDirectly) {
    instance.control().setParameter(parameterIndex(instance, "watchRestore"), 1.0);
    instance.control().setParameter(parameterIndex(instance, "gain"), 0.5);
    runBlocks(instance);
    const auto state = instance.control().getState();
    const std::vector<host::BlockEvent> on{host::midiEvent(0, 0x90, 60, 100)};
    const std::vector<host::BlockEvent> off{host::midiEvent(0, 0x80, 60, 0)};
    std::atomic<bool> lost{false};
    std::atomic<bool> stop{false};
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    for (int c = 0; c < 2; ++c) {
        input.channel(c).assign(static_cast<std::size_t>(blockFrames), 1.0f);
    }
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        const auto dry = [&] { return output.channel(0).back() == 1.0f; };
        while (!stop.load() && !lost.load()) {
            instance.process(input.view(), output.view(), {on.data(), on.size()});
            const bool sounded = !dry();
            instance.process(input.view(), output.view(), {off.data(), off.size()});
            if (sounded && dry()) {
                lost.store(true);  // it sounds, and its end fell into the pause
            }
        }
    });
    for (int i = 0; i < 50 && !lost.load(); ++i) {
        instance.control().setState(state);
    }
    stop.store(true);
    audio.join();
    REQUIRE(lost.load());
    runBlocks(instance);
    CHECK(pump([&] { return heldNotes(instance) == 0.0; }));
}

}  // namespace siann::hosting_test
