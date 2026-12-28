#pragma once

// A test double for host::PluginInstance (host_api is header-only): delays its
// input by the latency it reports and scales it by `gain`, counts process()
// calls and advances a fake clock by `processNanos` in each, so a PluginNode's
// timer sees a slow block without a real wait. With `keyed` set (m6c-sidechain)
// it reports the sidechain capability and a stereo sidechain port, and subtracts
// the key from its input before the delay: main minus key, so a key equal to the
// main input nulls.

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

#include "siann/host/interfaces.hpp"

namespace siann::test {

inline std::atomic<std::int64_t>& fakeClock() noexcept {
    static std::atomic<std::int64_t> clock{0};
    return clock;
}

inline std::int64_t fakeNow() noexcept {
    return fakeClock().load();
}

class NullControl final : public host::PluginControl {
public:
    std::vector<std::uint8_t> getState() override { return {}; }
    void setState(const std::vector<std::uint8_t>&) override {}
    // parameterCount parameters, ids "p0", "p1", ...
    std::vector<host::PluginParameterInfo> parameters() const override {
        std::vector<host::PluginParameterInfo> out(parameterCount);
        for (std::size_t i = 0; i < out.size(); ++i) {
            out[i].id = "p" + std::to_string(i);
        }
        return out;
    }
    double getParameter(int) const override { return 0.0; }
    void setParameter(int, double) override {}
    void openEditor(host::EditorOwner) override { throw std::runtime_error("no editor"); }
    void closeEditor() override {}
    bool editorOpen() const override { return false; }
    std::uintptr_t editorNativeHandle() const override { return 0; }
    void setEventSink(std::function<void(const host::PluginEvent&)>) override {}
    void pollStale() override {}

    std::size_t parameterCount = 64;
};

class DoublePlugin final : public host::PluginInstance {
public:
    static constexpr int kMaxDelay = 4096;

    explicit DoublePlugin(int latency = 0, float gainValue = 1.0f) : gain(gainValue), latency_(latency) {
        for (auto& line : ring_) {
            line.assign(kMaxDelay, 0.0f);
        }
    }

    host::PluginCapabilities capabilities() const override {
        host::PluginCapabilities out;
        out.sampleAccurateParameters = sampleAccurate;
        out.midiInput = midiInput;
        out.sidechain = keyed;
        return out;
    }
    int sidechainChannels() const noexcept override { return keyed && !refusesKey ? 2 : 0; }
    int latencyFrames() const override { return latency_.load(); }
    int tailFrames() const override { return 0; }
    void process(const host::AudioBufferView& input, const host::AudioBufferView& output,
                 host::EventList events) noexcept override {
        processWithKey(input, host::AudioBufferView{}, output, events);
    }
    void processWithKey(const host::AudioBufferView& input, const host::AudioBufferView& key,
                        const host::AudioBufferView& output, host::EventList events) noexcept override {
        lastKeyChannels.store(key.channelCount);
        if (calls.fetch_add(1) == 0 && sequence != nullptr) {
            firstCall = sequence->fetch_add(1);
        }
        lastEventCount.store(static_cast<int>(events.size()));
        // A copy of the block's events, into preallocated storage (no allocation here).
        receivedCount = 0;
        for (const host::BlockEvent& event : events) {
            if (receivedCount < received.size()) {
                received[receivedCount++] = event;
            }
        }
        fakeClock().fetch_add(processNanos.load());
        const int delay = latency_.load();
        for (int c = 0; c < output.channelCount; ++c) {
            auto& line = ring_[static_cast<std::size_t>(c % 2)];
            const float* in = input.channel(c < input.channelCount ? c : input.channelCount - 1);
            const float* minus =
                keyed && key.channelCount > 0 ? key.channel(c < key.channelCount ? c : key.channelCount - 1) : nullptr;
            for (int i = 0; i < output.frames; ++i) {
                const std::size_t write = (position_ + static_cast<std::size_t>(i)) % kMaxDelay;
                line[write] = minus == nullptr ? in[i] : in[i] - minus[i];
                output.channel(c)[i] =
                    line[(write + kMaxDelay - static_cast<std::size_t>(delay)) % kMaxDelay] * gain;
            }
        }
        position_ = (position_ + static_cast<std::size_t>(output.frames)) % kMaxDelay;
    }
    host::PluginControl& control() override { return control_; }
    std::uint64_t midiOutputOverflows() const noexcept override { return 0; }
    std::uint64_t midiOutputSysex() const noexcept override { return 0; }

    void setLatency(int frames) noexcept { latency_.store(frames); }
    // Before a node is built around the instance.
    void setParameterCount(std::size_t count) noexcept { control_.parameterCount = count; }

    std::atomic<int> calls{0};
    std::atomic<int> lastEventCount{-1};
    // The events of the last process() call, up to the array's size.
    std::array<host::BlockEvent, 4096> received{};
    // What capabilities() reports (m6a-precision): CLAP's true, JUCE's false.
    bool sampleAccurate = false;
    // Before a node is built around the instance (m6b-midi-graph).
    bool midiInput = false;
    // Before a node is built around the instance (m6c-sidechain).
    bool keyed = false;
    // With `keyed`: the capability stays, the sidechain port reports no channels.
    bool refusesKey = false;
    // The key view's channels in the last block (0: no key).
    std::atomic<int> lastKeyChannels{-1};
    std::size_t receivedCount = 0;
    std::atomic<std::int64_t> processNanos{0};
    float gain = 1.0f;
    // When set, the first process() call takes the next number from it.
    std::atomic<int>* sequence = nullptr;
    int firstCall = -1;

private:
    std::atomic<int> latency_;
    std::vector<float> ring_[2];
    std::size_t position_ = 0;
    NullControl control_;
};

}  // namespace siann::test
