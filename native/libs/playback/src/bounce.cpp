// Bounce and stems (m6c-bounce; spec, "Graph ownership", Bounce, and "siann-graph
// and siann-engine", Bounce and stems): the live graph, taken offline, rendered in
// one pass for every target.

#include <algorithm>
#include <chrono>
#include <set>
#include <stdexcept>
#include <thread>
#include <utility>

#include "siann/engine/offline.hpp"
#include "siann/playback/playback_engine.hpp"

namespace siann::playback {

namespace {

// How long beginBounce() waits for the fade-out: the graph driver's watchdog bound.
constexpr std::chrono::milliseconds kFadeOutWait{500};

// "mix", or the meter key of "track:<id>" / "bus:<id>"; empty for a malformed target.
std::string meterKeyOf(const std::string& target) {
    if (target == "mix") {
        return target;
    }
    for (const std::string_view prefix : {std::string_view("track:"), std::string_view("bus:")}) {
        if (target.size() > prefix.size() && target.compare(0, prefix.size(), prefix) == 0) {
            const std::string id = target.substr(prefix.size());
            return prefix == "track:" ? trackSlotKey(id) : busSlotKey(id);
        }
    }
    return {};
}

void checkTargets(const model::Document& document, const std::vector<std::string>& targets) {
    if (targets.empty() || targets.size() > kMaxBounceTargets) {
        throw BounceError("invalid_params", "targets must hold 1 to 256 entries");
    }
    std::set<std::string> seen;
    for (const std::string& target : targets) {
        if (!seen.insert(target).second) {
            throw BounceError("invalid_params", "the target " + target + " is listed twice");
        }
        const std::string key = meterKeyOf(target);
        if (key.empty()) {
            throw BounceError("invalid_params", "a target is mix, track:<id> or bus:<id>, not " + target);
        }
        if (target.rfind("track:", 0) == 0 && document.track(target.substr(6)) == nullptr) {
            throw BounceError("not_found", "no track " + target.substr(6));
        }
        if (target.rfind("bus:", 0) == 0 && document.bus(target.substr(4)) == nullptr) {
            throw BounceError("not_found", "no bus " + target.substr(4));
        }
    }
}

}  // namespace

BounceRun::BounceRun(realtime::GraphDriver& driver, realtime::Butler& butler, bool pumpButler,
                     graph::PreparedGraph& prepared, std::uint64_t generation, std::int64_t start, std::int64_t frames,
                     std::int64_t sampleRate, std::vector<detail::BounceTap> taps,
                     std::vector<realtime::DiskStream*> streams)
    : driver_(driver),
      butler_(butler),
      pumpButler_(pumpButler),
      graph_(prepared),
      generation_(generation),
      start_(start),
      frames_(frames),
      sampleRate_(sampleRate),
      taps_(std::move(taps)),
      streams_(std::move(streams)) {}

void BounceRun::waitForStreams(std::int64_t position, int frames, const std::atomic<bool>* cancel) {
    const auto covered = [&] {
        return std::all_of(streams_.begin(), streams_.end(), [&](const realtime::DiskStream* stream) {
            return stream->covers(position, static_cast<std::size_t>(frames));
        });
    };
    while (!covered()) {
        if (cancel != nullptr && cancel->load(std::memory_order_acquire)) {
            throw BounceError("cancelled", "the bounce was cancelled");
        }
        if (pumpButler_) {
            butler_.runOnce();  // no butler thread: this thread fills the rings
        } else {
            std::this_thread::sleep_for(std::chrono::microseconds(200));
        }
    }
}

std::vector<media::AudioBuffer> BounceRun::render(const std::atomic<bool>* cancel,
                                                  const std::function<void(std::int64_t, std::int64_t)>& progress) {
    if (rendered_) {
        throw std::logic_error("a bounce renders once");
    }
    rendered_ = true;
    std::int64_t maxShift = 0;
    for (const detail::BounceTap& tap : taps_) {
        maxShift = std::max(maxShift, tap.shift);
    }
    std::vector<media::AudioBuffer> outputs(taps_.size());
    for (media::AudioBuffer& output : outputs) {
        output.info = media::AudioInfo{2, sampleRate_, frames_};
        output.samples.assign(static_cast<std::size_t>(frames_ * 2), 0.0f);
    }
    driver_.locateOffline(generation_, start_);
    const int block = graph_.maxBlockFrames();
    const std::int64_t total = frames_ + maxShift;
    for (std::int64_t done = 0; done < total; done += block) {
        if (cancel != nullptr && cancel->load(std::memory_order_acquire)) {
            throw BounceError("cancelled", "the bounce was cancelled");
        }
        const int n = static_cast<int>(std::min<std::int64_t>(block, total - done));
        waitForStreams(start_ + done, n, cancel);
        const host::AudioBufferView& mix = driver_.renderOfflineBlock(start_ + done, n);
        for (std::size_t t = 0; t < taps_.size(); ++t) {
            const detail::BounceTap& tap = taps_[t];
            const host::AudioBufferView& view = tap.mix ? mix : graph_.nodeOutput(tap.node);
            if (view.channelCount < 1) {
                continue;
            }
            const float* left = view.channel(0);
            const float* right = view.channel(view.channelCount > 1 ? 1 : 0);  // a mono tap on both sides
            std::vector<float>& samples = outputs[t].samples;
            for (int i = 0; i < n; ++i) {
                const std::int64_t index = done + i - tap.shift;
                if (index < 0 || index >= frames_) {
                    continue;
                }
                samples[static_cast<std::size_t>(index * 2)] = left[i];
                samples[static_cast<std::size_t>(index * 2 + 1)] = right[i];
            }
        }
        if (progress) {
            progress(std::clamp<std::int64_t>(done + n - maxShift, 0, frames_), frames_);
        }
    }
    return outputs;
}

std::unique_ptr<BounceRun> PlaybackEngine::beginBounce(std::int64_t start, std::optional<std::int64_t> frames,
                                                       const std::vector<std::string>& targets) {
    if (!loaded_) {
        throw std::logic_error("load the playback engine before bouncing");
    }
    if (bounce_) {
        throw BounceError("bounce_active", "a bounce is running");
    }
    // The bounce renders the document and its automation, never a value only the
    // dispatcher's overlay holds (spec, "Graph ownership", Bounce, item 4).
    if (!gestureValues_.empty()) {
        throw BounceError("gesture_open", "a gesture holds a value the document does not have; end or cancel it");
    }
    if (!bindings_.empty() || !waiting_.empty()) {
        throw BounceError("gesture_open", "an armed lane's write entry holds its parameter; disarm the lane");
    }
    checkTargets(*latest_, targets);
    if (start < 0) {
        throw BounceError("invalid_params", "start must not be negative");
    }
    const std::int64_t length = frames.value_or(engine::documentEnd(*latest_) - start);
    if (length <= 0) {
        throw BounceError("invalid_params", "the bounce range is empty");
    }

    detail::BounceState state;
    state.deviceRan = driver_.state() == realtime::DriverState::realtime;
    if (state.deviceRan && transport_.playing()) {
        // A running transport is ducked, then stopped: the callback renders the
        // fade-out before the device stops. A device that stopped calling back
        // ends the wait at the watchdog's bound, and the stop cuts.
        driver_.requestFadeOut();
        const auto deadline = std::chrono::steady_clock::now() + kFadeOutWait;
        while (!driver_.fadedOut() && std::chrono::steady_clock::now() < deadline) {
            if (options_.awaitDevice) {
                options_.awaitDevice();
            } else {
                std::this_thread::sleep_for(std::chrono::microseconds(200));
            }
        }
    }
    state.playhead = transport_.position();
    transport_.stop();
    driver_.stop();  // the callback has exited: the live graph is this thread's
    driver_.poll();  // stopped: what waited for the callback is applied
    const auto restore = [&] {
        if (state.deviceRan && device_ != nullptr) {
            device_->close();
            driver_.start(*device_, deviceConfig_);
        }
    };
    // The bounce renders the heard document: a compile that waited is published now.
    if (prepared_) {
        publishPrepared();
    }
    // A commit that waits for its compile, or a head whose compile failed in
    // tick() (the file may be back): the graph is latest_'s or the bounce does
    // not start (spec, "Graph ownership", Bounce, item 5).
    if (pendingDoc_ || graphStale_) {
        pendingDoc_.reset();
        try {
            compile(*latest_);
        } catch (...) {
            restore();  // the older graph plays on, as after a failed compile in tick()
            throw;
        }
        const std::uint64_t generation = driver_.appliedLocate();
        const std::int64_t playhead = driver_.playhead();
        for (realtime::DiskStream* stream : prepared_->fresh) {
            butler_.addStream(*stream, playhead, generation);
        }
        publishPrepared();
    }
    publishLanes();

    std::vector<detail::BounceTap> taps;
    const graph::PreparedGraph* live = driver_.liveGraph();
    if (live == nullptr) {
        restore();
        throw BounceError("bounce_unavailable", "no graph to bounce");
    }
    for (const std::string& target : targets) {
        detail::BounceTap tap;
        if (target == "mix") {
            tap.mix = true;
            tap.shift = live->totalLatency();
        } else {
            const auto slot = meterSlots_.find(meterKeyOf(target));
            if (slot == meterSlots_.end()) {
                restore();
                throw BounceError("not_found", "no channel " + target + " in the graph");
            }
            tap.node = slot->second;
            tap.shift = std::max<std::int64_t>(live->outputLatency(slot->second), 0);
        }
        taps.push_back(tap);
    }
    std::vector<realtime::DiskStream*> streams;
    for (const auto& [trackId, track] : liveTracks_) {
        if (track.stream != nullptr) {
            streams.push_back(track.stream);
        }
    }
    if (options_.butlerThread) {
        butler_.start();  // a no-op when the device's start started it
    }
    transport_.locate(start);  // the butler prepares the bounce's range
    const std::uint64_t generation = transport_.generation();
    graph::PreparedGraph* taken = driver_.beginOffline();
    if (taken == nullptr) {
        restore();
        throw BounceError("bounce_unavailable", "no graph to bounce");
    }
    plugins_.setBlocksComing(true);  // the offline-render thread is the instances' source of blocks
    bounce_ = state;
    return std::make_unique<BounceRun>(driver_, butler_, !options_.butlerThread, *taken, generation, start, length,
                                       latest_->root().sampleRate, std::move(taps), std::move(streams));
}

void PlaybackEngine::endBounce() {
    if (!bounce_) {
        return;
    }
    const detail::BounceState state = *bounce_;
    driver_.endOffline();  // installs a graph that waited, applies what waited in the inboxes
    bounce_.reset();
    if (state.deviceRan && device_ != nullptr) {
        device_->close();
        driver_.start(*device_, deviceConfig_);  // the transport stays stopped
        plugins_.setBlocksComing(true);
    } else {
        plugins_.setBlocksComing(false);
    }
    transport_.locate(state.playhead);
}

}  // namespace siann::playback
