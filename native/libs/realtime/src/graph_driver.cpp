#include "siann/realtime/graph_driver.hpp"

#include <algorithm>
#include <cassert>
#include <climits>
#include <cmath>
#include <stdexcept>
#include <vector>

#include "siann/realtime/recorder.hpp"
#include "siann/realtime/stream_resampler.hpp"

namespace siann::realtime {

namespace {
// Every meterOutbox buffer gets its entries here, on the control side.
detail::MeterFrame emptyMeterFrame(std::size_t capacity) {
    detail::MeterFrame frame;
    frame.entries.resize(capacity);
    return frame;
}

constexpr int kDefaultSrcBlock = 64;  // session frames per step when no graph is live at start

// Device frames to session frames, rounding to nearest.
std::int64_t toSessionFrames(std::int64_t frames, std::int64_t sessionRate, std::int64_t deviceRate) {
    return (frames * sessionRate + deviceRate / 2) / deviceRate;
}

struct PlanarBuffer {
    std::vector<std::vector<float>> data;
    std::vector<float*> pointers;

    void allocate(int channels, int frames) {
        data.assign(static_cast<std::size_t>(channels), std::vector<float>(static_cast<std::size_t>(frames), 0.0f));
        pointers.clear();
        for (auto& c : data) {
            pointers.push_back(c.data());
        }
    }
};

}  // namespace

// Everything the SRC path needs on the audio thread, built on the control
// side by start() and dropped by stop().
struct GraphDriver::SrcPath {
    std::int64_t sessionRate = 0;
    std::int64_t deviceRate = 0;
    int block = 0;  // session frames per step
    int outputChannels = 0;
    std::unique_ptr<StreamResampler> output;  // session -> device
    std::unique_ptr<StreamResampler> input;   // device -> session; null without inputs

    // The FIFO: two block slots per channel; `head` is the block fed next, so
    // between steps the FIFO holds exactly one block.
    PlanarBuffer slots[2];
    int head = 0;
    // Device-rate output produced but not yet sent to the device.
    PlanarBuffer carry;
    int carryRead = 0;
    int carryCount = 0;
    // Session frames fed to the output resampler so far (including the silent
    // lookahead). Between steps the next block rendered is resampler input
    // [fed + block, fed + 2 * block) and starts at the playhead, so the
    // timeline position of input index 0 is playhead - (fed + block). It is
    // computed when needed, never stored: while stopped `fed` keeps growing
    // and a locate moves the playhead, and both must show up at once.
    std::int64_t fed = 0;

    // Input path.
    int maxInputFrames = 0;
    std::vector<const float*> inputPointers;
    PlanarBuffer inputScratch;
    std::int64_t inputProduced = 0;  // session frames the input resampler produced so far
    std::int64_t stampLead = 0;      // srcOutputLatencyFrames + srcInputLatencyFrames

    // Monitoring (m5b-engine-monitoring): the resampled input waits here for the
    // step that renders it. A ring of `monitorCapacity` frames per channel,
    // primed with srcMonitorFifoFrames of silence; each step takes one block
    // into `monitorBlock`, the graph's input for that block.
    PlanarBuffer monitorRing;
    int monitorCapacity = 0;
    int monitorRead = 0;
    int monitorCount = 0;
    PlanarBuffer monitorBlock;
};

GraphDriver::GraphDriver(Options options)
    : options_(options),
      automationOutbox_(options.automationCapacity),
      meterOutbox_(emptyMeterFrame(options.meterCapacity)) {
    if (options_.fadeFrames <= 0) {
        throw std::invalid_argument("fadeFrames must be positive");
    }
    if (options_.capture.slots > 0) {
        bank_ = std::make_unique<CaptureBank>(options_.capture);
    }
    if (options_.midiCapture.slots > 0) {
        midiBank_ = std::make_unique<MidiCaptureBank>(options_.midiCapture);
    }
}

GraphDriver::~GraphDriver() {
    if (state_ == DriverState::realtime) {
        stop();
    }
}

void GraphDriver::setUpResampling(const host::AudioDeviceConfig& config) {
    src_.reset();
    const std::int64_t sessionRate = config.sampleRate;
    const std::int64_t deviceRate = deviceStatus_.sampleRate > 0 ? deviceStatus_.sampleRate : sessionRate;
    latency_ = LatencyReport{};
    latency_.sessionRate = sessionRate;
    latency_.deviceRate = deviceRate;
    latency_.inputLatencyFrames = toSessionFrames(deviceStatus_.inputLatencyFrames, sessionRate, deviceRate);
    latency_.outputLatencyFrames = toSessionFrames(deviceStatus_.outputLatencyFrames, sessionRate, deviceRate);

    if (deviceRate != sessionRate) {
        auto path = std::make_unique<SrcPath>();
        path->sessionRate = sessionRate;
        path->deviceRate = deviceRate;
        path->block = current_ != nullptr ? current_->maxBlockFrames() : kDefaultSrcBlock;
        // The channels the graph renders (the master pair), not the device's: the
        // driver maps them to the main output pair (m5c-engine-io).
        const int deviceOutputs = deviceStatus_.outputChannels > 0 ? deviceStatus_.outputChannels : config.outputChannels;
        const int rendered = std::max(std::min(kRenderChannels, deviceOutputs), 1);
        path->outputChannels = rendered;
        path->output = std::make_unique<StreamResampler>(static_cast<double>(sessionRate),
                                                         static_cast<double>(deviceRate), rendered, path->block);
        path->slots[0].allocate(rendered, path->block);
        path->slots[1].allocate(rendered, path->block);
        path->carry.allocate(rendered, 2 * path->output->maxOutputFrames());

        // Feed the resampler its lookahead in silence, so the first callback
        // renders only its share and the output delay is exactly the report.
        const int lookahead = path->output->lookaheadFrames();
        PlanarBuffer produced;
        produced.allocate(rendered, path->output->maxOutputFrames());
        for (int done = 0; done < lookahead;) {
            const int n = std::min(path->block, lookahead - done);
            const int out = path->output->process(path->slots[0].pointers.data(), n, produced.pointers.data());
            if (path->carryCount + out > 2 * path->output->maxOutputFrames()) {
                throw std::logic_error("the resampler produced more than its lookahead allows");
            }
            for (int c = 0; c < rendered; ++c) {
                std::copy_n(produced.data[static_cast<std::size_t>(c)].begin(), out,
                            path->carry.data[static_cast<std::size_t>(c)].begin() + path->carryCount);
            }
            path->carryCount += out;
            done += n;
        }
        path->fed = lookahead;  // slots[0] (silence) is the primed FIFO block
        latency_.srcOutputLatencyFrames = lookahead + path->block;

        // The channels the device opened, which may be fewer than asked (a listing
        // that counts none asks for up to 32): the callback's input has these.
        const int inputChannels = std::min(config.inputChannels, deviceStatus_.inputChannels);
        if (inputChannels > 0) {
            const int maxIn = deviceStatus_.bufferFrames > 0 ? deviceStatus_.bufferFrames : config.bufferFrames;
            path->maxInputFrames = maxIn;
            path->input = std::make_unique<StreamResampler>(static_cast<double>(deviceRate),
                                                            static_cast<double>(sessionRate), inputChannels, maxIn);
            path->inputPointers.assign(static_cast<std::size_t>(inputChannels), nullptr);
            path->inputScratch.allocate(inputChannels, path->input->maxOutputFrames());
            latency_.srcInputLatencyFrames =
                toSessionFrames(path->input->lookaheadFrames(), sessionRate, deviceRate);
            // The steps run ahead of the input resampler by less than a block plus
            // its lookahead (and a frame or two of rounding): the FIFO starts that
            // full, so a step never waits for input.
            const int prime = static_cast<int>(latency_.srcInputLatencyFrames) + path->block + 4;
            path->monitorCapacity = prime + 4 * (path->input->maxOutputFrames() + path->block);
            path->monitorRing.allocate(inputChannels, path->monitorCapacity);
            path->monitorBlock.allocate(inputChannels, path->block);
            path->monitorCount = prime;  // silence
            latency_.srcMonitorFifoFrames = prime;
        }
        path->stampLead = latency_.srcOutputLatencyFrames + latency_.srcInputLatencyFrames;
        src_ = std::move(path);
    }

    // The device's terms only; latency() adds the monitored path's when asked.
    latency_.recordOffsetFrames = latency_.outputLatencyFrames + latency_.inputLatencyFrames +
                                  latency_.srcOutputLatencyFrames + latency_.srcInputLatencyFrames;
    // m6b-midi-record: a key struck as a frame is heard lands one callback later
    // (and the MIDI input's lead through SRC, set in start()), in the span of a
    // frame that is the output's terms later still.
    const std::int64_t callbackFrames = toSessionFrames(
        deviceStatus_.bufferFrames > 0 ? deviceStatus_.bufferFrames : config.bufferFrames, sessionRate, deviceRate);
    latency_.midiRecordOffsetFrames = latency_.outputLatencyFrames + latency_.srcOutputLatencyFrames + callbackFrames +
                                      (src_ != nullptr ? src_->block + 2 : 0);
    resampling_ = ResamplingState{src_ != nullptr, deviceRate, sessionRate,
                                  latency_.srcOutputLatencyFrames + latency_.srcInputLatencyFrames};
}

std::uint64_t GraphDriver::publish(std::unique_ptr<graph::PreparedGraph> graph) {
    return publishInFamily(std::move(graph), 0);
}

std::uint64_t GraphDriver::publishInFamily(std::unique_ptr<graph::PreparedGraph> graph, std::uint64_t family) {
    if (!graph) {
        throw std::invalid_argument("cannot publish a null graph");
    }
    const std::uint64_t epoch = nextEpoch_++;
    owned_.emplace(epoch, std::move(graph));
    families_[epoch] = family != 0 ? family : epoch;
    latencyFault_.reset();  // compiled or recompiled for the nodes' current latencies
    if (state_ == DriverState::stopped) {
        installDirectly(epoch);
    } else if (inFlight_ || state_ != DriverState::realtime) {
        if (waiting_) {
            retire(*waiting_);  // superseded before it was ever sent
        }
        waiting_ = epoch;
    } else {
        send(epoch);
    }
    return epoch;
}

void GraphDriver::start(host::AudioDevice& device, const host::AudioDeviceConfig& config) {
    if (state_ != DriverState::stopped) {
        throw std::logic_error("the graph driver is already running");
    }
    if (config.sampleRate > 0) {
        clickSound_ = ClickSound::build(config.sampleRate);  // the session rate
        clickBurst_ = clickSound_.normal.size();
    }
    clickCursor_ = -1;
    // The loudness meter keeps its history unless the session rate changes.
    if (config.sampleRate > 0 &&
        (!loudnessMeter_ || loudnessMeter_->sampleRate() != static_cast<double>(config.sampleRate))) {
        loudnessMeter_ = std::make_unique<dsp::LoudnessMeter>(static_cast<double>(config.sampleRate), kLoudnessChannels);
        publishLoudness();
    }
    applyLoudnessReset();
    deviceStatus_ = device.open(config);
    setUpResampling(config);
    // m5c-engine-io: the main pair as wanted, or the first two where the device lacks
    // it, at full level; the test tone's terms at the device rate, nothing sounding.
    {
        const int outputs = deviceStatus_.outputChannels > 0 ? deviceStatus_.outputChannels : config.outputChannels;
        const int rendered = std::min(kRenderChannels, outputs);
        const int wanted = mainFirst_.load(std::memory_order_acquire);
        appliedFirst_ = pairFits(wanted, rendered, outputs) ? wanted : 0;
        pairLevel_ = options_.fadeFrames;
        const double rate = static_cast<double>(latency_.deviceRate > 0 ? latency_.deviceRate : config.sampleRate);
        toneFrames_ = std::llround(rate * kTestToneMs / 1'000.0);
        toneFade_ = std::max<std::int64_t>(std::llround(rate * kTestToneFadeMs / 1'000.0), 1);
        toneStep_ = 2.0 * 3.14159265358979323846 * kTestToneHz / rate;
        toneAmplitude_ = std::pow(10.0, kTestToneDbfs / 20.0);
        toneGeneration_ = toneRequest_.load(std::memory_order_acquire) >> kToneShift;  // a request before this start is void
        toneAdopted_.store(toneGeneration_, std::memory_order_release);
        toneOn_ = false;
        toneActive_.store(false, std::memory_order_release);
        clearDeviceInputMeters();  // another device or input: nothing of the last one's levels
    }
    srcUnderruns_.store(0, std::memory_order_relaxed);
    srcMonitorUnderruns_.store(0, std::memory_order_relaxed);
    midiEventsDropped_.store(0, std::memory_order_relaxed);
    renderInput_ = {};
    // Through SRC a step renders up to a block ahead of the device's frames (and a
    // frame or two of rounding).
    midiInputs_.start(latency_.sessionRate, latency_.deviceRate, src_ != nullptr ? src_->block + 2 : 0);
    timing_.reset();
    load_.reset();
    fadeOut_ = false;  // a fade-out ends with the device that rendered it
    fadeOutRemaining_ = 0;
    fadeOutRequest_.store(false, std::memory_order_relaxed);
    fadedOut_.store(false, std::memory_order_relaxed);
    deviceLost_.store(false, std::memory_order_release);
    device.setOnStopped([this](bool) { deviceLost_.store(true, std::memory_order_release); });
    device_ = &device;
    state_ = DriverState::realtime;
    // The live graph is already in current_; starting the device thread
    // publishes it to the callback. Every callback is timed into timing_
    // (spec, "Realtime rules and enforcement": a deadline miss is counted,
    // never acted on here) and, from the same two clock reads, into load_.
    device.start([this](const host::AudioBufferView& in, const host::AudioBufferView& out) {
        const std::int64_t begin = nowNanos();
        midiInputs_.begin(begin, out.frames);
        process(in, out);
        const std::int64_t duration = nowNanos() - begin;
        timing_.record(out.frames, deviceStatus_.sampleRate, duration);
        load_.record(out.frames, deviceStatus_.sampleRate, duration);
    });
}

void GraphDriver::requestLoudnessReset() noexcept {
    loudnessResetRequested_.fetch_add(1, std::memory_order_release);
    if (state_ == DriverState::stopped) {
        applyLoudnessReset();  // no callback runs: the meter is ours
    }
}

void GraphDriver::applyLoudnessReset() noexcept {
    const std::uint64_t requested = loudnessResetRequested_.load(std::memory_order_acquire);
    if (requested == loudnessResetApplied_) {
        return;
    }
    loudnessResetApplied_ = requested;
    if (loudnessMeter_) {
        loudnessMeter_->reset();
        publishLoudness();
    }
}

void GraphDriver::publishLoudness() noexcept {
    loudnessMomentary_.store(static_cast<float>(loudnessMeter_->momentary()), std::memory_order_relaxed);
    loudnessShortTerm_.store(static_cast<float>(loudnessMeter_->shortTerm()), std::memory_order_relaxed);
    loudnessIntegrated_.store(static_cast<float>(loudnessMeter_->integrated()), std::memory_order_relaxed);
}

void GraphDriver::meterLoudness(const host::AudioBufferView& output, int offset, int frames, bool sounding) noexcept {
    if (!loudnessMeter_) {
        return;
    }
    if (sounding) {
        const float* channels[kLoudnessChannels] = {};
        const int count = std::min(output.channelCount, kLoudnessChannels);
        for (int c = 0; c < count; ++c) {
            channels[c] = output.channel(c) + offset;
        }
        loudnessMeter_->process(channels, count, frames);
    } else {
        // Stopped: the span is digital silence (spec, Protocol v0 item 31).
        loudnessMeter_->processSilence(frames);
    }
    publishLoudness();
}

std::int64_t GraphDriver::nowNanos() const noexcept {
    if (options_.nowNanos != nullptr) {
        return options_.nowNanos();
    }
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

void GraphDriver::attachRecorder(Recorder* recorder) {
    if (state_ != DriverState::stopped) {
        throw std::logic_error("attach a recorder while the driver is stopped");
    }
    recorder_ = recorder;
}

void GraphDriver::stop() {
    if (state_ != DriverState::realtime) {
        return;
    }
    state_ = DriverState::stopping;
    device_->stop();  // returns after the callback has exited
    finishStop();
}

void GraphDriver::poll() {
    lendClickTempo();  // reclaims retired tables, then lends a waiting one
    reclaimLanes();
    if (state_ == DriverState::stopped) {
        midiInputs_.adopt();
        midiInputs_.reclaim();
        drainPasses();  // nobody else drives the graph; apply changes here
        drainParams();
        drainCycle();
        drainClickTempo();
        reclaimClickTempos();
        TransportCommand command;
        while (transportInbox_.pop(command)) {
            applyLocate(command);
        }
        handleLatencyChanges();
        return;
    }
    if (state_ != DriverState::realtime) {
        return;
    }
    if (deviceLost_.load(std::memory_order_acquire)) {
        stop();
        return;
    }
    midiInputs_.reclaim();
    drainRetired();
    handleLatencyChanges();
    if (inFlight_ && std::chrono::steady_clock::now() - sentAt_ > options_.ackTimeout) {
        ++watchdogTrips_;
        stop();
    }
}

graph::PreparedGraph* GraphDriver::beginOffline() {
    if (state_ == DriverState::offline) {
        throw std::logic_error("the graph driver is already offline");
    }
    if (current_ == nullptr && !inFlight_ && !waiting_) {
        return nullptr;  // nothing to render: the device keeps running
    }
    stop();  // from realtime: the callback has exited, a graph in flight is installed
    if (state_ != DriverState::stopped) {
        throw std::logic_error("the graph driver cannot go offline now");
    }
    if (waiting_) {
        const std::uint64_t epoch = *waiting_;
        waiting_.reset();
        installDirectly(epoch);
    }
    if (current_ == nullptr) {
        return nullptr;
    }
    state_ = DriverState::offline;
    return current_;
}

void GraphDriver::locateOffline(std::uint64_t generation, std::int64_t position) noexcept {
    if (state_ == DriverState::offline && current_ != nullptr) {
        current_->locate(generation, position);
    }
}

const host::AudioBufferView& GraphDriver::renderOfflineBlock(std::int64_t start, int frames) noexcept {
    static const host::AudioBufferView kEmpty{};
    if (state_ != DriverState::offline || current_ == nullptr || frames <= 0) {
        return kEmpty;
    }
    graph::ProcessContext context{start, std::min(frames, current_->maxBlockFrames())};
    context.rolling = true;
    context.offline = true;  // a monitored track renders its clips
    current_->process(context);
    return current_->output();
}

void GraphDriver::endOffline() {
    if (state_ != DriverState::offline) {
        return;
    }
    state_ = DriverState::stopped;
    if (waiting_) {
        const std::uint64_t epoch = *waiting_;
        waiting_.reset();
        installDirectly(epoch);
    }
    poll();  // stopped: what waited in the inboxes is applied here
}

LatencyReport GraphDriver::latency() const noexcept {
    LatencyReport report = latency_;
    const graph::PreparedGraph* live = liveGraph();
    report.monitoredPathLatencyFrames = live != nullptr ? live->totalLatency() : 0;
    report.recordOffsetFrames += report.monitoredPathLatencyFrames;
    report.midiRecordOffsetFrames += report.monitoredPathLatencyFrames;
    report.monitorInputPathFrames = live != nullptr ? live->monitorPathLatency() : 0;
    report.monitorRoundTripFrames = report.inputLatencyFrames + report.outputLatencyFrames +
                                    report.srcOutputLatencyFrames +
                                    report.srcMonitorFifoFrames + report.monitorInputPathFrames;
    return report;
}

const graph::PreparedGraph* GraphDriver::liveGraph() const noexcept {
    const auto live = owned_.find(liveEpoch_);
    return live == owned_.end() ? nullptr : live->second.get();
}

void GraphDriver::handleLatencyChanges() {
    // The live graph's outbox: the audio thread produces, this side consumes.
    // A graph sent or waiting to be sent replaces the live one, so the live
    // graph's changes are stale then; drop them.
    const auto live = owned_.find(liveEpoch_);
    if (live == owned_.end()) {
        return;
    }
    const bool superseded = inFlight_.has_value() || waiting_.has_value();
    bool changed = false;
    graph::LatencyChange change;
    while (live->second->popLatencyChange(change)) {
        if (!superseded) {
            lastLatencyChange_ = LatencyChange{liveEpoch_, change.slot, change.latency};
            changed = true;
        }
    }
    if (!changed) {
        return;
    }
    // Recompile with state migration; the result keeps the live graph's slots.
    std::unique_ptr<graph::PreparedGraph> recompiled;
    try {
        recompiled = live->second->recompile();
    } catch (const graph::GraphError& error) {
        // Flagged, not silently misaligned: the live graph keeps its old
        // compensation until a later change recompiles successfully.
        ++latencyRecompileFailures_;
        latencyFault_ = LatencyFault{lastLatencyChange_->epoch, lastLatencyChange_->slot, lastLatencyChange_->latency,
                                     error.code(), error.what()};
        return;
    }
    ++latencyRecompiles_;
    publishInFamily(std::move(recompiled), families_.at(liveEpoch_));
}

bool GraphDriver::pushParam(const ParamChange& change) noexcept {
    if (!paramInbox_.push(change)) {
        return false;
    }
    ++paramsPushed_;
    return true;
}

bool GraphDriver::pushPass(const PassCommand& command) noexcept {
    PassCommand stamped = command;
    stamped.afterParams = paramsPushed_;
    if (!passInbox_.push(stamped)) {
        return false;
    }
    ++passesPushed_;
    return true;
}

bool GraphDriver::popAutomation(AutomationRecord& record) noexcept {
    if (automationOutbox_.pop(record)) {
        return true;
    }
    if (state_ != DriverState::stopped) {
        return false;
    }
    sendAllOwed();  // no callback runs: the table is ours
    return automationOutbox_.pop(record);
}

bool GraphDriver::swapLanes(std::unique_ptr<LaneTable> table) {
    if (!table) {
        return true;
    }
    table->afterParams = paramsPushed_;
    table->afterPasses = passesPushed_;
    if (state_ == DriverState::stopped) {
        // Nobody runs the callback: the live graph is ours.
        drainPasses();
        drainParams();
        applyLanes(*table);
        ++laneSent_;
        ++laneDone_;
        laneApplied_ = table->applied;
        return true;  // the old curves are freed here with the table
    }
    if (laneInFlight_ || state_ != DriverState::realtime) {
        return false;
    }
    LaneTable* raw = table.get();
    if (!laneInbox_.push(raw)) {
        return false;
    }
    laneInFlight_ = std::move(table);
    ++laneSent_;
    return true;
}

void GraphDriver::reclaimLanes() {
    LaneTable* returned = nullptr;
    while (laneRetire_.pop(returned)) {
        if (laneInFlight_.get() == returned) {
            laneApplied_ = returned->applied;
            laneInFlight_.reset();  // frees the old curves, on this thread
            ++laneDone_;
        }
    }
}

bool GraphDriver::pushLocate(const TransportCommand& command) noexcept {
    return transportInbox_.push(command);
}

bool GraphDriver::pushCycle(const CycleCommand& command) noexcept {
    return cycleInbox_.push(command);
}

void GraphDriver::setClickTempo(std::unique_ptr<const ClickTempo> tempo) {
    if (!tempo) {
        return;
    }
    // The newest wins: a table still waiting was never lent and goes now.
    pendingClickTempo_ = std::move(tempo);
    lendClickTempo();
}

void GraphDriver::lendClickTempo() {
    reclaimClickTempos();
    if (!pendingClickTempo_) {
        return;
    }
    if (state_ == DriverState::stopped) {
        // Nobody runs the callback: the audio-side fields are ours.
        drainClickTempo();
        reclaimClickTempos();
        const ClickTempo* old = clickTempo_;
        clickTempo_ = pendingClickTempo_.get();
        clickCursor_ = -1;
        clickTempos_.push_back(std::move(pendingClickTempo_));
        std::erase_if(clickTempos_, [old](const auto& owned) { return owned.get() == old; });
        return;
    }
    // Every table in clickInbox or clickRetire is one of clickTempos_, so
    // below kClickTempoTables neither queue can be full (spec, "Queues").
    // Otherwise the table waits for a poll() after the audio thread retired
    // some.
    if (clickTempos_.size() >= kClickTempoTables) {
        return;
    }
    const ClickTempo* raw = pendingClickTempo_.get();
    clickTempos_.push_back(std::move(pendingClickTempo_));
    const bool pushed = clickInbox_.push(raw);
    assert(pushed);
    (void)pushed;
}

void GraphDriver::drainCycle() noexcept {
    CycleCommand command;
    while (cycleInbox_.pop(command)) {
        cycle_ = command;
    }
}

void GraphDriver::drainClickTempo() noexcept {
    const ClickTempo* next = nullptr;
    while (clickInbox_.pop(next)) {
        if (clickTempo_ != nullptr) {
            // Cannot fail: at most kClickTempoTables tables are lent at a time.
            clickRetire_.push(clickTempo_);
        }
        clickTempo_ = next;
        clickCursor_ = -1;
    }
}

void GraphDriver::reclaimClickTempos() {
    const ClickTempo* retired = nullptr;
    while (clickRetire_.pop(retired)) {
        std::erase_if(clickTempos_, [retired](const auto& owned) { return owned.get() == retired; });
    }
}

bool GraphDriver::popMeter(MeterSample& sample) noexcept {
    while (meterCursor_ >= meterOutbox_.front().count) {
        if (!meterOutbox_.take()) {
            return false;
        }
        meterCursor_ = 0;
    }
    const detail::MeterFrame& frame = meterOutbox_.front();
    const detail::MeterFrame::Entry& entry = frame.entries[meterCursor_++];
    sample = MeterSample{frame.epoch, entry.slot, frame.blockStart, frame.frames, entry.reading};
    return true;
}

void GraphDriver::applyLocate(const TransportCommand& command) noexcept {
    // A pass covers one contiguous range. A stop that came first wins.
    endPasses(playing_.load() ? PassEnd::located : PassEnd::stopped);
    lastLocate_ = command;
    playhead_.store(command.position, std::memory_order_release);
    if (current_ != nullptr) {
        current_->locate(command.generation, command.position);
    }
    if (countIn_.active) {
        endCountIn(false);  // a newer locate ends a count-in; it may carry its own
    }
    if (command.play && !playing_.load()) {
        if (command.countIn.beats > 0 && command.countIn.beatFrames > 0.0 &&
            command.generation > pausedThrough_.load()) {
            // Held at the position for the count-in; renderBlock starts it.
            countIn_ = detail::CountInRun{true,
                                          command.generation,
                                          command.countIn.beats,
                                          command.countIn.beatFrames,
                                          0,
                                          std::llround(command.countIn.beats * command.countIn.beatFrames),
                                          0,
                                          0};
            countInGeneration_.store(command.generation, std::memory_order_release);
            countingIn_.store(true, std::memory_order_release);
        } else {
            startRolling(command.generation);
        }
    }
    // After the playhead: a reader that sees this generation sees its position.
    appliedLocate_.store(command.generation, std::memory_order_release);
}

void GraphDriver::startRolling(std::uint64_t generation) noexcept {
    // Start, then undo it if pause() covers this generation. With sequentially
    // consistent operations either this thread sees the pause or pause()'s
    // store of false comes after ours, so a pause racing a queued start always
    // wins.
    playing_.store(true);
    if (generation <= pausedThrough_.load()) {
        playing_.store(false);
    } else if (current_ != nullptr && current_->monitors() && pathRise_ == 0 && !pathDuck_) {
        // A graph that monitors was audible while stopped (its monitored
        // input): raise only the sources, which were silent, so the input
        // keeps its level across the start.
        pathEdges_ = current_->startEdges();
        pathRise_ = options_.fadeFrames;
        startRise_ = true;
    } else {
        riseRemaining_ = options_.fadeFrames;  // from silence: fade in
    }
}

void GraphDriver::endCountIn(bool start) noexcept {
    const std::uint64_t generation = countIn_.generation;
    countIn_.active = false;
    countingIn_.store(false, std::memory_order_release);
    if (start) {
        startRolling(generation);
    }
}

void GraphDriver::replayLocate() noexcept {
    if (current_ != nullptr && lastLocate_.generation != 0) {
        current_->locate(lastLocate_.generation, lastLocate_.position);
    }
}

void GraphDriver::send(std::uint64_t epoch) {
    if (!graphInbox_.push(Handoff{owned_.at(epoch).get(), epoch, families_.at(epoch)})) {
        throw std::logic_error("graphInbox full with no transition in flight");
    }
    inFlight_ = epoch;
    sentAt_ = std::chrono::steady_clock::now();
}

void GraphDriver::installDirectly(std::uint64_t epoch) {
    const std::uint64_t old = liveEpoch_;
    current_ = owned_.at(epoch).get();
    currentEpoch_ = epoch;
    currentFamily_ = families_.at(epoch);
    liveEpoch_ = epoch;
    replayLocate();
    riseRemaining_ = options_.fadeFrames;
    pathRise_ = 0;
    pathEdges_ = {};
    startRise_ = false;
    if (old != 0 && old != epoch) {
        retire(old);
    }
}

void GraphDriver::retire(std::uint64_t epoch) {
    const auto found = families_.find(epoch);
    const std::uint64_t family = found != families_.end() ? found->second : epoch;
    if (found != families_.end()) {
        families_.erase(found);
    }
    if (owned_.erase(epoch) == 0 || !options_.onRetired) {
        return;
    }
    // A latency recompile still playing keeps the family's instances alive.
    const bool familyLeft = std::any_of(families_.begin(), families_.end(),
                                        [family](const auto& entry) { return entry.second == family; });
    if (!familyLeft) {
        options_.onRetired(family);
    }
}

void GraphDriver::drainRetired() {
    Handoff h;
    while (retireOutbox_.pop(h)) {
        if (h.epoch != 0) {
            retire(h.epoch);
        }
        if (inFlight_) {
            liveEpoch_ = *inFlight_;
            inFlight_.reset();
        }
    }
    if (!inFlight_ && waiting_) {
        const std::uint64_t epoch = *waiting_;
        waiting_.reset();
        send(epoch);
    }
}

void GraphDriver::finishStop() {
    // The callback has exited: the audio-side fields are ours again.
    // Write passes end here, on the control side, in the graph they ran in and
    // after everything sent to them; what the audio thread left in the lane
    // queue is applied as it would have been.
    drainLanes();
    drainPasses();
    drainParams();
    endPasses(PassEnd::stopped);
    Handoff h;
    while (graphInbox_.pop(h)) {
        next_ = h;  // a graph sent but never picked up
    }
    if (next_.graph != nullptr) {
        if (current_ != nullptr && currentEpoch_ != next_.epoch) {
            retire(currentEpoch_);
        }
        current_ = next_.graph;
        currentEpoch_ = next_.epoch;
        currentFamily_ = next_.family;
        next_ = {};
        replayLocate();
    }
    duckActive_ = false;
    duckRemaining_ = 0;
    pathDuck_ = false;
    pathRise_ = 0;
    pathEdges_ = {};
    startRise_ = false;
    toneOn_ = false;  // a device stop ends the test tone, and one still asked for
    toneActive_.store(false, std::memory_order_release);
    toneAdopted_.store(toneRequest_.load(std::memory_order_acquire) >> kToneShift, std::memory_order_release);
    if (countIn_.active) {
        endCountIn(false);  // the device stopped: the transport stays stopped
    }
    countInBurst_ = static_cast<std::size_t>(-1);
    if (locatePending_) {
        applyLocate(pendingLocate_);
        locatePending_ = false;
    }
    drainCycle();
    drainClickTempo();
    reclaimClickTempos();
    if (retirePending_ && unsentRetire_.epoch != 0) {
        retire(unsentRetire_.epoch);
    }
    unsentRetire_ = {};
    retirePending_ = false;
    while (retireOutbox_.pop(h)) {
        if (h.epoch != 0) {
            retire(h.epoch);
        }
    }
    liveEpoch_ = currentEpoch_;
    inFlight_.reset();
    state_ = DriverState::stopped;
    reclaimLanes();
    device_ = nullptr;
    src_.reset();
    lendClickTempo();  // a table still waiting is installed directly
    if (waiting_) {
        const std::uint64_t epoch = *waiting_;
        waiting_.reset();
        installDirectly(epoch);
    }
}

// ---- the range of a loop recording (m6b-loop-takes) -------------------------

void GraphDriver::setCaptureLoop(std::optional<CaptureLoop> loop) noexcept {
    const std::uint32_t turn = captureLoopTurn_.load();
    captureLoopTurn_.store(turn + 1);  // odd: being written
    captureLoopSet_.store(loop.has_value() && loop->left < loop->right);
    captureLoopLeft_.store(loop ? loop->left : 0);
    captureLoopRight_.store(loop ? loop->right : 0);
    captureLoopTurn_.store(turn + 2);
}

std::int64_t GraphDriver::capturePass() const noexcept {
    const std::uint64_t published = capturePass_.load(std::memory_order_acquire);
    const bool current = static_cast<std::uint32_t>(published >> 32) == captureLoopTurn_.load();
    return current ? static_cast<std::int64_t>(published & 0xFFFFFFFFu) : 0;
}

void GraphDriver::adoptCaptureLoop() noexcept {
    const std::uint32_t turn = captureLoopTurn_.load();
    if (turn == loopTurn_ || turn % 2 != 0) {
        return;
    }
    const bool set = captureLoopSet_.load();
    const CaptureLoop range{captureLoopLeft_.load(), captureLoopRight_.load()};
    if (captureLoopTurn_.load() != turn) {
        return;  // written meanwhile: the next callback takes the newer one
    }
    loopTurn_ = turn;
    looping_ = set;
    loop_ = range;
    loopPass_ = 0;
    loopBegun_ = false;
    publishCapturePass();
}

// Asked after the block: what a recorder took of it already counts. It stays set
// while none runs, between an overflow and the next take.
void GraphDriver::captureBankBlock(const host::AudioBufferView& input, std::int64_t stamp, bool playing) noexcept {
    bank_->process(input, stamp, playing, looping_);
    if (looping_ && !loopBegun_) {
        loopBegun_ = bank_->anyRecording();
    }
}

void GraphDriver::publishCapturePass() noexcept {
    const auto pass = static_cast<std::uint64_t>(std::min<std::int64_t>(loopPass_, 0xFFFFFFFF));
    capturePass_.store((static_cast<std::uint64_t>(loopTurn_) << 32) | pass, std::memory_order_release);
}

// ---- audio thread ----------------------------------------------------------

void GraphDriver::process(const host::AudioBufferView& input, const host::AudioBufferView& deviceOutput) noexcept {
    meterDeviceInput(input);
    // The graph renders the master pair into the main output pair (m5c-engine-io).
    const host::AudioBufferView output = mainPair(deviceOutput);
    if (!fadeOut_ && fadeOutRequest_.load(std::memory_order_acquire)) {
        fadeOut_ = true;  // m6c-bounce: this block fades the output out
        fadeOutRemaining_ = options_.fadeFrames;
    }
    adoptCaptureLoop();
    drainCycle();
    drainClickTempo();
    drainLanes();
    sendAllOwed();
    if (retirePending_ && retireOutbox_.push(unsentRetire_)) {
        retirePending_ = false;
    }
    if (!duckActive_) {
        Handoff h;
        if (graphInbox_.pop(h)) {
            if (current_ == nullptr) {
                current_ = h.graph;
                currentEpoch_ = h.epoch;
                currentFamily_ = h.family;
                replayLocate();
                riseRemaining_ = options_.fadeFrames;
                if (!retireOutbox_.push(Handoff{nullptr, 0})) {  // acknowledge: nothing retired
                    unsentRetire_ = Handoff{nullptr, 0};
                    retirePending_ = true;
                }
            } else {
                next_ = h;
                duckActive_ = true;
                duckRemaining_ = options_.fadeFrames;
                // A latency recompile of the live graph ramps only its
                // affected edges, unless a rise (whole or path) is still running.
                pathDuck_ = riseRemaining_ == 0 && pathRise_ == 0 && h.graph->recompiledFrom() == current_;
            }
        }
    }
    if (!playing_.load(std::memory_order_acquire)) {
        // Stopped before this callback: the passes end as stopped, with the
        // values sent to them, ahead of a locate that followed the stop.
        drainPasses();
        drainParams();
        endPasses(PassEnd::stopped);
    }
    if (!duckActive_ && !locatePending_) {
        TransportCommand command;
        if (transportInbox_.pop(command)) {
            if (current_ == nullptr || !playing_.load(std::memory_order_acquire)) {
                // Stopped, nothing to duck: the players are silent and keep no
                // position a listener hears, and a locate does not move the
                // monitored input of a graph that monitors. A start raises the
                // sources only in such a graph (applyLocate).
                applyLocate(command);
            } else {
                pendingLocate_ = command;
                locatePending_ = true;
                duckActive_ = true;
                duckRemaining_ = options_.fadeFrames;
            }
        }
    }

    drainPasses();  // each after the parameter changes pushed before it
    drainParams();
    applyLoudnessReset();
    if (countIn_.active && countIn_.generation <= pausedThrough_.load()) {
        endCountIn(false);  // stopped during the count-in: it ends, the transport stays
    }

    const bool playing = playing_.load(std::memory_order_acquire);
    if (!playing) {
        endPasses(PassEnd::stopped);  // nothing is captured while stopped
    }
    if (src_ == nullptr) {
        // After this block's transport command: the input block lines up with
        // the output block rendered from the current playhead in this same
        // callback, so a start captures from its first block. A count-in that
        // ends inside this callback splits it: the input before the split is
        // the held transport's, the rest is captured from the playhead it holds.
        const std::int64_t stamp = captureStamp(playhead_.load(std::memory_order_relaxed));
        if (countIn_.active) {
            const int split =
                static_cast<int>(std::min<std::int64_t>(countIn_.end - countIn_.elapsed, input.frames));
            captureDirect(input, 0, split, stamp, false);
            if (split < input.frames) {
                captureDirect(input, split, input.frames - split, stamp, true);
            }
        } else {
            captureDirect(input, 0, input.frames, stamp, playing);
        }
    }
    bool rolling = playing;  // turns true where a count-in ends
    if (src_ != nullptr) {
        processResampled(input, output, rolling);
    } else {
        // The callback's own input, frame for frame with the output it renders.
        renderInput_ = input.channels != nullptr && input.frames >= output.frames ? input : host::AudioBufferView{};
        const int chunk = current_ != nullptr ? current_->maxBlockFrames() : output.frames;
        for (int offset = 0; offset < output.frames; offset += chunk) {
            renderBlock(output, offset, std::min(chunk, output.frames - offset), rolling);
        }
        renderInput_ = {};
    }
    finishMainPair(deviceOutput);
    addTestTone(deviceOutput);

    if (duckActive_ && duckRemaining_ == 0) {
        const bool swapped = next_.graph != nullptr;
        if (swapped) {
            const Handoff old{current_, currentEpoch_, currentFamily_};
            const bool recompiled = next_.graph->recompiledFrom() == current_;
            current_ = next_.graph;
            currentEpoch_ = next_.epoch;
            currentFamily_ = next_.family;
            next_ = {};
            replayLocate();
            if (recompiled) {
                // Hold the affected edges at zero until the rebuilt delay
                // lines are full, then raise them (EdgeRamp: remaining above
                // the fade holds). A hold or rise still running from an
                // earlier recompile carries over: its delay lines are shared
                // with this graph and may still be filling. Merged before the
                // old graph (which owns pathEdges_) goes to the butler.
                const std::int64_t settle = std::min<std::int64_t>(current_->settleFrames(), INT_MAX / 2);
                // A start's rise holds no delay line: it does not carry over
                // (the whole output rises after this duck anyway).
                const std::span<const std::uint8_t> carried =
                    pathRise_ > 0 && !startRise_ ? pathEdges_ : std::span<const std::uint8_t>{};
                const int carriedRise = startRise_ ? 0 : pathRise_;
                pathEdges_ = current_->holdEdges(carried);
                pathRise_ = std::max(static_cast<int>(settle) + options_.fadeFrames, carriedRise);
            } else {
                pathEdges_ = {};
                pathRise_ = 0;  // a new graph rises as a whole
            }
            startRise_ = false;
            if (!retireOutbox_.push(old)) {
                unsentRetire_ = old;
                retirePending_ = true;
            }
        } else if (locatePending_) {
            applyLocate(pendingLocate_);
            locatePending_ = false;
        }
        duckActive_ = false;
        if (pathDuck_) {
            pathDuck_ = false;  // the output itself was not ramped
        } else {
            riseRemaining_ = options_.fadeFrames;
        }
    }
    if (fadeOut_ && fadeOutRemaining_ == 0 && !fadedOut_.load(std::memory_order_relaxed)) {
        // Faded out: the transport stops where the fade ended, the output stays
        // silent until the device stops.
        playing_.store(false);
        fadedOut_.store(true, std::memory_order_release);
    }
}

void GraphDriver::drainParams(std::uint64_t upTo) noexcept {
    // Older epochs are dropped, the current epoch applies, and the first change
    // for a newer epoch waits until that graph has been swapped in. A latency
    // recompile keeps the slots of its family's epoch, so changes for that
    // epoch apply to it too.
    for (;;) {
        ParamChange change;
        if (paramHeld_) {
            change = heldParam_;
        } else if (paramsTaken_ >= upTo || !paramInbox_.pop(change)) {
            return;
        } else {
            ++paramsTaken_;
        }
        if (change.epoch > currentEpoch_) {
            heldParam_ = change;
            paramHeld_ = true;
            return;
        }
        paramHeld_ = false;
        if ((change.epoch == currentEpoch_ || change.epoch == currentFamily_) && current_ != nullptr) {
            current_->setParameter(change.slot, change.paramId, change.value, change.rampFrames);
        }
    }
}

// ---- write passes (audio thread, or the control side while stopped) ---------

void GraphDriver::drainPasses(std::uint64_t upTo) noexcept {
    // As drainParams: a command for a newer epoch waits at the head until that
    // graph is live, so the commands keep their order.
    for (;;) {
        PassCommand command;
        if (passHeld_) {
            command = heldPass_;
        } else if (passesTaken_ >= upTo || !passInbox_.pop(command)) {
            return;
        } else {
            ++passesTaken_;
        }
        drainParams(command.afterParams);
        if (command.epoch > currentEpoch_ && command.action != PassAction::close) {
            heldPass_ = command;
            passHeld_ = true;
            return;
        }
        if (!applyPass(command)) {
            heldPass_ = command;
            passHeld_ = true;
            return;
        }
        passHeld_ = false;
    }
}

bool GraphDriver::applyPass(const PassCommand& command) noexcept {
    detail::OpenPass* found = nullptr;
    for (detail::OpenPass& entry : passes_) {
        if (entry.used && entry.passId == command.passId) {
            found = &entry;
            break;
        }
    }
    switch (command.action) {
        case PassAction::open:
        case PassAction::rebind:
            if (found == nullptr) {
                for (detail::OpenPass& entry : passes_) {
                    if (!entry.used) {
                        found = &entry;
                        *found = detail::OpenPass{};
                        found->used = true;
                        found->passId = command.passId;
                        break;
                    }
                }
            }
            if (found == nullptr) {
                // Full. The engine never arms more than the table holds, so an
                // entry is only waiting for room in the outbox to close: the
                // command waits for it.
                return std::none_of(passes_.begin(), passes_.end(),
                                    [](const detail::OpenPass& entry) { return entry.closing; });
            }
            found->epoch = command.epoch;
            found->slot = command.slot;
            found->paramId = command.paramId;
            return true;
        case PassAction::close:
            if (found == nullptr) {
                return true;
            }
            found->closing = true;
            if (found->open) {
                endPass(*found, PassEnd::closed);
            } else if (found->owesEnd) {
                found->owedEnd.reason = PassEnd::closed;  // its last pass ends with the entry
                sendOwed(*found);
            } else {
                // No pass ran: the end marker with pass 0 says the entry is gone.
                found->owesEnd = true;
                found->owedEnd =
                    AutomationRecord{found->passId, 0, true, PassEnd::closed, found->lastFrame, found->last, 0};
                sendOwed(*found);
            }
            return true;
    }
    return true;
}

void GraphDriver::sendOwed(detail::OpenPass& entry) noexcept {
    if (entry.owesValue) {
        if (!pushAutomation(entry.owedValue)) {
            return;
        }
        entry.owesValue = false;
    }
    if (entry.owesEnd) {
        if (!pushAutomation(entry.owedEnd)) {
            return;
        }
        entry.owesEnd = false;
    }
    if (entry.closing) {
        entry = detail::OpenPass{};
    }
}

void GraphDriver::sendAllOwed() noexcept {
    for (detail::OpenPass& entry : passes_) {
        if (entry.used && entry.owesEnd) {
            sendOwed(entry);
        }
    }
}

bool GraphDriver::passBound(const detail::OpenPass& entry) const noexcept {
    return current_ != nullptr && (entry.epoch == currentEpoch_ || entry.epoch == currentFamily_);
}

std::size_t GraphDriver::passReserve() const noexcept {
    std::size_t used = 0;
    for (const detail::OpenPass& entry : passes_) {
        used += entry.used ? 1 : 0;
    }
    return 2 * used;  // a final value and an end marker per entry
}

bool GraphDriver::pushAutomation(const AutomationRecord& record) noexcept {
    return automationOutbox_.push(record);
}

void GraphDriver::capturePasses(std::int64_t position, int frames) noexcept {
    const std::size_t capacity = automationOutbox_.capacity();
    const std::size_t reserve = passReserve();
    // Room for a value while the reserve stays free.
    const auto room = [&] { return capacity - std::min(capacity, automationOutbox_.sizeApprox()) > reserve; };
    for (detail::OpenPass& entry : passes_) {
        if (!entry.used || !passBound(entry)) {
            continue;
        }
        double value = 0.0;
        if (!current_->parameterValue(entry.slot, entry.paramId, value)) {
            continue;
        }
        const std::int64_t arrival = current_->arrivalLatency(entry.slot);
        const std::int64_t sample = std::max<std::int64_t>(position - arrival, 0);
        if (!entry.open) {
            if (entry.owesEnd) {
                continue;  // the last pass's end is still to be sent
            }
            entry.open = true;
            ++entry.pass;
            entry.captured = false;
            entry.pending = false;
            entry.droppedSince = 0;
            entry.dropped = 0;
        }
        if (entry.pending && room()) {
            pushAutomation(AutomationRecord{entry.passId, entry.pass, false, PassEnd::closed, entry.pendingSample,
                                            entry.pendingValue, entry.droppedSince});
            entry.pending = false;
            entry.droppedSince = 0;
        }
        if (!entry.captured || value != entry.last) {
            if (!entry.pending && room()) {
                pushAutomation(AutomationRecord{entry.passId, entry.pass, false, PassEnd::closed, sample, value, 0});
            } else {
                if (entry.pending) {
                    ++entry.dropped;  // the newer value replaces it
                    ++entry.droppedSince;
                }
                entry.pending = true;
                entry.pendingSample = sample;
                entry.pendingValue = value;
            }
            entry.captured = true;
            entry.last = value;
        }
        entry.lastFrame = std::max<std::int64_t>(position + frames - 1 - arrival, 0);
    }
}

void GraphDriver::endPass(detail::OpenPass& entry, PassEnd reason) noexcept {
    if (!entry.open) {
        return;
    }
    double value = entry.last;
    if (passBound(entry)) {
        (void)current_->parameterValue(entry.slot, entry.paramId, value);
    }
    if (entry.pending) {
        ++entry.dropped;  // the final value supersedes it
        ++entry.droppedSince;
        entry.pending = false;
    }
    // The reserve kept two slots for this entry; ends that come faster than the
    // control side drains still wait here for room.
    entry.owesValue = true;
    entry.owesEnd = true;
    entry.owedValue =
        AutomationRecord{entry.passId, entry.pass, false, reason, entry.lastFrame, value, entry.droppedSince};
    entry.owedEnd = AutomationRecord{entry.passId, entry.pass, true, reason, entry.lastFrame, value, entry.dropped};
    entry.droppedSince = 0;
    entry.open = false;
    entry.captured = false;
    entry.last = value;
    sendOwed(entry);  // may free the entry
}

void GraphDriver::endPasses(PassEnd reason) noexcept {
    for (detail::OpenPass& entry : passes_) {
        if (entry.used && entry.open) {
            endPass(entry, reason);
        } else if (entry.used && entry.owesEnd && reason == PassEnd::stopped &&
                   entry.owedEnd.reason != PassEnd::closed) {
            entry.owedEnd.reason = reason;  // a Latch entry ends with the stop
        }
    }
}

void GraphDriver::drainLanes() noexcept {
    LaneTable* table = nullptr;
    while (laneInbox_.pop(table)) {
        drainPasses(table->afterPasses);
        drainParams(table->afterParams);
        applyLanes(*table);
        laneRetire_.push(table);  // one in flight: never full
    }
}

void GraphDriver::applyLanes(LaneTable& table) noexcept {
    table.applied = current_ != nullptr && (table.epoch == currentEpoch_ || table.epoch == currentFamily_);
    if (!table.applied) {
        return;
    }
    for (auto& [slot, lanes] : table.entries) {
        current_->swapLanes(slot, lanes);
    }
    for (const LaneTable::Param& param : table.params) {
        current_->setParameter(param.slot, param.paramId, param.value, 0);
    }
}

void GraphDriver::pushMeters(std::int64_t position, int frames) noexcept {
    detail::MeterFrame& frame = meterOutbox_.back();
    frame.epoch = currentEpoch_;
    frame.blockStart = position;
    frame.frames = frames;
    frame.count = 0;
    std::uint64_t dropped = 0;
    for (const graph::NodeId slot : current_->meteredNodes()) {
        if (frame.count < frame.entries.size()) {
            frame.entries[frame.count++] = detail::MeterFrame::Entry{slot, current_->meterReading(slot)};
        } else {
            ++dropped;  // full: drop, never wait
        }
    }
    if (meterOutbox_.publish()) {
        dropped += meterOutbox_.back().count;  // the dispatcher never read that frame
    }
    if (dropped != 0) {
        meterDrops_.fetch_add(dropped, std::memory_order_relaxed);
    }
}

void GraphDriver::processResampled(const host::AudioBufferView& input, const host::AudioBufferView& output,
                                   bool playing) noexcept {
    SrcPath& s = *src_;
    // The input resampler runs whenever the device has inputs: the recorder and
    // the bank take its chunks, and so does the monitoring FIFO.
    if (s.input != nullptr && input.channels != nullptr && input.channelCount >= s.input->channels()) {
        // Session frame m of the input resampler is device input time
        // m * deviceRate / sessionRate; the output path played timeline position
        // m + base there. Stamped as the playhead would be with that latency.
        // base is taken now, before this callback renders: after a stop or a
        // locate it is the base the blocks rendered from here on will use.
        const std::int64_t base = captureStamp(playhead_.load(std::memory_order_relaxed)) - (s.fed + s.block);
        const int channels = s.input->channels();
        for (int offset = 0; offset < input.frames; offset += s.maxInputFrames) {
            const int n = std::min(s.maxInputFrames, input.frames - offset);
            for (int c = 0; c < channels; ++c) {
                s.inputPointers[static_cast<std::size_t>(c)] = input.channel(c) + offset;
            }
            const int produced = s.input->process(s.inputPointers.data(), n, s.inputScratch.pointers.data());
            const std::int64_t stamp = s.inputProduced + base + s.stampLead;
            s.inputProduced += produced;
            const host::AudioBufferView resampled{s.inputScratch.pointers.data(), channels, produced};
            if (recorder_ != nullptr) {
                recorder_->capture(resampled, stamp, playing);
            }
            if (bank_) {
                captureBankBlock(resampled, stamp, playing);
            }
            pushMonitor(resampled);
        }
    }

    // Each step yields at least block * deviceRate / sessionRate - 1 frames
    // once the lookahead is in, so this bound is never reached in practice.
    const std::int64_t maxSteps =
        static_cast<std::int64_t>(output.frames) * s.sessionRate / s.deviceRate / s.block + 3;
    const int channels = std::min(output.channelCount, s.outputChannels);
    std::int64_t steps = 0;
    int written = 0;
    bool rolling = playing;  // turns true where a count-in ends inside a step
    while (written < output.frames) {
        if (s.carryCount > 0) {
            const int n = std::min(s.carryCount, output.frames - written);
            for (int c = 0; c < channels; ++c) {
                const float* from = s.carry.pointers[static_cast<std::size_t>(c)] + s.carryRead;
                std::copy_n(from, n, output.channel(c) + written);
            }
            for (int c = channels; c < output.channelCount; ++c) {
                std::fill_n(output.channel(c) + written, n, 0.0f);
            }
            s.carryRead += n;
            s.carryCount -= n;
            written += n;
            continue;
        }
        if (steps == maxSteps) {
            for (int c = 0; c < output.channelCount; ++c) {
                std::fill_n(output.channel(c) + written, output.frames - written, 0.0f);
            }
            srcUnderruns_.fetch_add(static_cast<std::uint64_t>(output.frames - written), std::memory_order_relaxed);
            break;
        }
        srcStep(rolling);
        ++steps;
    }
}

void GraphDriver::srcStep(bool& playing) noexcept {
    SrcPath& s = *src_;
    const int fresh = s.head ^ 1;
    const host::AudioBufferView view{s.slots[fresh].pointers.data(), s.outputChannels, s.block};
    const int chunk = current_ != nullptr ? std::min(current_->maxBlockFrames(), s.block) : s.block;
    renderInput_ = takeMonitorBlock();
    for (int offset = 0; offset < s.block; offset += chunk) {
        renderBlock(view, offset, std::min(chunk, s.block - offset), playing);
    }
    renderInput_ = {};
    s.carryCount = s.output->process(s.slots[s.head].pointers.data(), s.block, s.carry.pointers.data());
    s.carryRead = 0;
    s.fed += s.block;
    s.head = fresh;
}

void GraphDriver::renderBlock(const host::AudioBufferView& output, int offset, int frames, bool& playing) noexcept {
    // Cycle: a block that reaches the right locator renders up to it, wraps,
    // and renders the rest from the left locator (spec, "Cycle").
    while (frames > 0) {
        if (countIn_.active) {
            // Count-in: the transport held up to the frame it starts at, then
            // the rest of the block playing (spec, "Click").
            const std::int64_t left = countIn_.end - countIn_.elapsed;
            if (left > 0) {
                const int span = static_cast<int>(std::min<std::int64_t>(frames, left));
                renderSpan(output, offset, span, false);
                offset += span;
                frames -= span;
            }
            if (countIn_.elapsed >= countIn_.end) {
                endCountIn(true);
                playing = playing_.load(std::memory_order_acquire);
            }
            continue;
        }
        const std::int64_t position = playhead_.load(std::memory_order_relaxed);
        // A loop recording wraps at its own range (m6b-loop-takes); while any other
        // recording captures, the wrap is suspended (m5b-engine-record).
        const std::int64_t left = looping_ ? loop_.left : cycle_.left;
        const std::int64_t right = looping_ ? loop_.right : cycle_.right;
        const bool armed = looping_ || (cycle_.enabled && left < right && !captureActive_.load(std::memory_order_acquire));
        const bool wraps =
            playing && current_ != nullptr && armed && position < right && position + frames >= right;
        const int span = wraps ? static_cast<int>(right - position) : frames;
        renderSpan(output, offset, span, playing);
        if (wraps) {
            endPasses(PassEnd::wrapped);  // at the last frame before the jump
            wrapTo(left);
        }
        offset += span;
        frames -= span;
    }
}

// The one block a graph that does not monitor gets after a stop, or after a graph with
// a MIDI input: its MIDI sources and plugins end every sounding note. Nothing of it is heard or metered and the playhead stays.
void GraphDriver::releaseNotes(std::int64_t position, int frames) noexcept {
    graph::ProcessContext context{position, frames};
    context.rolling = false;
    current_->process(context);
    notesMaySound_ = false;
}

void GraphDriver::wrapTo(std::int64_t left) noexcept {
    // A locate of the armed generation without a duck: the streams claim the
    // slot the butler prefilled from the left locator. A generation already
    // applied (the next wrap not armed in time), or none for this locator, still
    // moves the playhead; the streams then count underruns as after a late locate.
    playhead_.store(left, std::memory_order_release);
    if (cycle_.enabled && cycle_.left == left && cycle_.generation > appliedLocate_.load(std::memory_order_relaxed)) {
        lastLocate_ = TransportCommand{cycle_.generation, left, false};
        if (current_ != nullptr) {
            current_->locate(cycle_.generation, left);
        }
        appliedLocate_.store(cycle_.generation, std::memory_order_release);
    }
    if (looping_ && loopBegun_) {
        ++loopPass_;
        publishCapturePass();
    }
    cycleWraps_.fetch_add(1, std::memory_order_relaxed);
}

void GraphDriver::addClick(const host::AudioBufferView& output, int offset, int frames,
                           std::int64_t position) noexcept {
    const bool on = clickEnabled_.load(std::memory_order_acquire);
    if (!on || clickTempo_ == nullptr || clickSound_.normal.empty()) {
        clickCursor_ = -1;
        clickBurst_ = clickSound_.normal.size();
        return;
    }
    if (position != clickCursor_) {
        // Started, located, wrapped or a new tempo table: find the next beat.
        clickBeat_ = clickTempo_->firstBeatAtOrAfter(position);
        clickBeatFrame_ = clickTempo_->beatFrame(clickBeat_);
    }
    const float gain = clickGain_.load(std::memory_order_relaxed);
    const std::size_t length = clickSound_.normal.size();
    for (int i = 0; i < frames; ++i) {
        if (position + i == clickBeatFrame_) {
            clickBurst_ = 0;
            clickAccent_ = clickBeat_ % 4 == 0;
            ++clickBeat_;
            clickBeatFrame_ = clickTempo_->beatFrame(clickBeat_);
        }
        if (clickBurst_ < length) {
            const float v = (clickAccent_ ? clickSound_.accent : clickSound_.normal)[clickBurst_] * gain;
            ++clickBurst_;
            for (int c = 0; c < output.channelCount; ++c) {
                output.channel(c)[offset + i] += v;
            }
        }
    }
    clickCursor_ = position + frames;
}

void GraphDriver::addCountIn(const host::AudioBufferView& output, int offset, int frames) noexcept {
    const std::size_t length = clickSound_.normal.size();
    if (!countIn_.active && countInBurst_ >= length) {
        return;
    }
    const float gain = clickGain_.load(std::memory_order_relaxed);
    for (int i = 0; i < frames; ++i) {
        if (countIn_.active && countIn_.nextBeat < countIn_.beats &&
            countIn_.elapsed + i == countIn_.nextBeatFrame) {
            countInBurst_ = 0;
            countInAccent_ = countIn_.nextBeat % 4 == 0;
            ++countIn_.nextBeat;
            countIn_.nextBeatFrame = std::llround(countIn_.nextBeat * countIn_.beatFrames);
        }
        if (countInBurst_ < length) {
            const float v = (countInAccent_ ? clickSound_.accent : clickSound_.normal)[countInBurst_] * gain;
            ++countInBurst_;
            for (int c = 0; c < output.channelCount; ++c) {
                output.channel(c)[offset + i] += v;
            }
        }
    }
    if (countIn_.active) {
        countIn_.elapsed += frames;
    }
}

void GraphDriver::captureDirect(const host::AudioBufferView& input, int offset, int frames, std::int64_t stamp,
                                bool playing) noexcept {
    host::AudioBufferView view = input;
    if (offset > 0 && input.channels != nullptr) {
        const int channels = std::min(input.channelCount, kMaxRenderInputChannels);
        for (int c = 0; c < channels; ++c) {
            captureInputPointers_[static_cast<std::size_t>(c)] = input.channels[c] + offset;
        }
        view = host::AudioBufferView{captureInputPointers_.data(), channels, frames};
    } else {
        view.frames = frames;
    }
    if (recorder_ != nullptr) {
        recorder_->capture(view, stamp, playing);
    }
    if (bank_) {
        captureBankBlock(view, stamp, playing);
    }
}

void GraphDriver::pushMonitor(const host::AudioBufferView& resampled) noexcept {
    SrcPath& s = *src_;
    if (s.monitorCapacity == 0) {
        return;
    }
    // Never full in practice (the steps drain a block each); what does not fit is dropped.
    const int n = std::min(resampled.frames, s.monitorCapacity - s.monitorCount);
    const int channels = std::min(resampled.channelCount, static_cast<int>(s.monitorRing.pointers.size()));
    const int write = (s.monitorRead + s.monitorCount) % s.monitorCapacity;
    for (int c = 0; c < channels; ++c) {
        float* ring = s.monitorRing.pointers[static_cast<std::size_t>(c)];
        const float* from = resampled.channel(c);
        int at = write;
        for (int i = 0; i < n; ++i) {
            ring[at] = from[i];
            if (++at == s.monitorCapacity) {
                at = 0;
            }
        }
    }
    s.monitorCount += n;
}

host::AudioBufferView GraphDriver::takeMonitorBlock() noexcept {
    SrcPath& s = *src_;
    if (s.monitorCapacity == 0) {
        return {};
    }
    const int channels = static_cast<int>(s.monitorBlock.pointers.size());
    const int available = std::min(s.monitorCount, s.block);
    for (int c = 0; c < channels; ++c) {
        const float* ring = s.monitorRing.pointers[static_cast<std::size_t>(c)];
        float* out = s.monitorBlock.pointers[static_cast<std::size_t>(c)];
        int read = s.monitorRead;
        for (int i = 0; i < available; ++i) {
            out[i] = ring[read];
            if (++read == s.monitorCapacity) {
                read = 0;
            }
        }
        std::fill(out + available, out + s.block, 0.0f);
    }
    s.monitorRead = (s.monitorRead + available) % s.monitorCapacity;
    s.monitorCount -= available;
    if (available < s.block) {
        srcMonitorUnderruns_.fetch_add(static_cast<std::uint64_t>(s.block - available), std::memory_order_relaxed);
    }
    return host::AudioBufferView{s.monitorBlock.pointers.data(), channels, s.block};
}

void GraphDriver::renderSpan(const host::AudioBufferView& output, int offset, int frames, bool playing) noexcept {
    const std::int64_t position = playhead_.load(std::memory_order_relaxed);
    const graph::MidiInputBlock* const midiInput = midiInputs_.span(frames);  // processed or not
    if (midiBank_) {
        // m6b-midi-record: the span's MIDI input at the stamp of its first frame, before
        // the graph runs it, so a gate the bank writes applies to this span.
        midiBank_->process(midiInput, captureStamp(position), frames, playing && current_ != nullptr, looping_);
        if (looping_ && !loopBegun_) {
            loopBegun_ = midiBank_->anyRecording();
        }
    }
    const host::AudioBufferView* source = nullptr;
    // Path ramps run inside the graph on the affected edges only: the duck in
    // the old graph (with the recompiled graph's mask; the edges are the same)
    // and, after the swap, the hold and rise in the new one. A later locate,
    // recompile or structural publish may duck the whole output on top of a
    // path rise (which keeps counting down meanwhile).
    graph::EdgeRamp ramp;
    ramp.fadeFrames = options_.fadeFrames;
    if (pathDuck_) {
        ramp.edges = next_.graph->rampedEdges();
        ramp.remaining = duckRemaining_;
    } else if (pathRise_ > 0 && current_ != nullptr) {
        ramp.edges = pathEdges_;
        ramp.remaining = pathRise_;
        ramp.rising = true;
    }
    // The input of this span: renderInput_ from the span's offset.
    host::AudioBufferView spanInput{};
    if (renderInput_.channels != nullptr && offset + frames <= renderInput_.frames) {
        const int channels = std::min(renderInput_.channelCount, kMaxRenderInputChannels);
        for (int c = 0; c < channels; ++c) {
            renderInputPointers_[static_cast<std::size_t>(c)] = renderInput_.channels[c] + offset;
        }
        spanInput = host::AudioBufferView{renderInputPointers_.data(), channels, frames};
    }
    // A graph that monitors runs while stopped too (rolling false): the
    // playhead stays and the meters publish.
    if (current_ != nullptr && playing) {
        capturePasses(position, frames);
    }
    if (current_ != nullptr && (playing || current_->monitors())) {
        graph::ProcessContext context{position, frames};
        context.rolling = playing;
        context.input = spanInput.channels != nullptr ? &spanInput : nullptr;
        context.midiInput = midiInput;
        current_->process(context, ramp);
        notesMaySound_ = (playing && (notesMaySound_ || current_->holdsMidi())) || current_->hearsMidiInput();
        if (const std::uint64_t dropped = current_->takeDroppedMidi(); dropped != 0) {
            midiEventsDropped_.fetch_add(dropped, std::memory_order_release);
        }
        pushMeters(position, frames);
        source = &current_->output();
        if (playing) {
            playhead_.store(position + frames, std::memory_order_release);
        }
    } else if (current_ != nullptr && notesMaySound_) {
        releaseNotes(position, frames);
    }
    if (pathDuck_) {
        duckRemaining_ = std::max(duckRemaining_ - frames, 0);
    } else if (pathRise_ > 0) {
        pathRise_ = std::max(pathRise_ - frames, 0);
        startRise_ = startRise_ && pathRise_ > 0;
    }
    const float fade = static_cast<float>(options_.fadeFrames);
    for (int i = 0; i < frames; ++i) {
        float gain = 1.0f;
        if (pathDuck_) {
            // the output is not scaled during a path duck
        } else if (duckActive_) {
            gain = duckRemaining_ > 0 ? static_cast<float>(duckRemaining_) / fade : 0.0f;
            if (duckRemaining_ > 0) {
                --duckRemaining_;
            }
        } else if (riseRemaining_ > 0) {
            gain = 1.0f - static_cast<float>(riseRemaining_) / fade;
            --riseRemaining_;
        }
        if (fadeOut_) {
            gain *= fadeOutRemaining_ > 0 ? static_cast<float>(fadeOutRemaining_) / fade : 0.0f;
            if (fadeOutRemaining_ > 0) {
                --fadeOutRemaining_;
            }
        }
        for (int c = 0; c < output.channelCount; ++c) {
            float v = 0.0f;
            if (source != nullptr && c < source->channelCount) {
                v = source->channel(c)[i] * gain;
            }
            output.channel(c)[offset + i] = v;
        }
    }
    // The loudness meter: after the duck and rise, before the click (spec,
    // "Master path"), silence while the graph does not play.
    meterLoudness(output, offset, frames, source != nullptr);
    // After the graph's output and its meters, before device-side SRC; only
    // while the graph plays.
    if (source != nullptr && playing) {
        addClick(output, offset, frames, position);
    }
    // The count-in (spec, "Click"): at the same tap, whether or not the metronome
    // is on, while the transport is held (and the last burst's tail after it).
    addCountIn(output, offset, frames);
}

// ---- device I/O (m5c-engine-io; spec, Protocol v0 item 46) ------------------

bool GraphDriver::startTestTone(int first, int channels) noexcept {
    if (state_ != DriverState::realtime || first > kMaxOutputFirst || channels < 1 || channels > kRenderChannels ||
        !pairFits(first, channels, deviceStatus_.outputChannels)) {
        return false;
    }
    // first is 0 to kMaxOutputFirst and channels 1 or 2 here: eight bits each.
    toneNext_ = std::max(toneNext_, toneRequest_.load(std::memory_order_acquire) >> kToneShift) + 1;
    toneRequest_.store((toneNext_ << kToneShift) | (static_cast<std::uint64_t>(channels) << 8) |
                           static_cast<std::uint64_t>(first),
                       std::memory_order_release);
    return true;
}

void GraphDriver::stopTestTone() noexcept {
    toneStop_.store(toneRequest_.load(std::memory_order_acquire) >> kToneShift, std::memory_order_release);
}

bool GraphDriver::testToneSounding() const noexcept {
    // The adopted generation first: the audio thread sets toneActive_ before it.
    const std::uint64_t adopted = toneAdopted_.load(std::memory_order_acquire);
    return adopted != toneRequest_.load(std::memory_order_acquire) >> kToneShift ||
           toneActive_.load(std::memory_order_acquire);
}

void GraphDriver::setDeviceInputMetering(bool on) noexcept {
    if (on && !deviceMetering_.load(std::memory_order_acquire)) {
        // Cleared before the audio thread is told to meter, so it only adds to silence.
        clearDeviceInputMeters();
    }
    deviceMetering_.store(on, std::memory_order_release);
}

// Control side, while the audio thread does not meter (metering off, or no device
// running): the last block's peak and RMS and the held peak of every channel.
void GraphDriver::clearDeviceInputMeters() noexcept {
    for (detail::DeviceMeterSlot& slot : deviceMeters_) {
        slot.peak.store(0.0f, std::memory_order_relaxed);
        slot.held.store(0.0f, std::memory_order_relaxed);
        slot.rms.store(0.0f, std::memory_order_relaxed);
    }
}

DeviceInputMeter GraphDriver::takeDeviceInputMeter(int channel) noexcept {
    DeviceInputMeter out;
    if (channel < 0 || channel >= kMaxDeviceInputMeters) {
        return out;
    }
    detail::DeviceMeterSlot& slot = deviceMeters_[static_cast<std::size_t>(channel)];
    out.peak = std::max(slot.peak.load(std::memory_order_relaxed), slot.held.exchange(0.0f, std::memory_order_relaxed));
    out.rms = slot.rms.load(std::memory_order_relaxed);
    out.blocks = deviceInputBlocks_.load(std::memory_order_acquire);
    return out;
}

// Audio thread: each device input channel's peak and RMS, before anything else of
// the callback sees the input; nothing is written while metering is off.
void GraphDriver::meterDeviceInput(const host::AudioBufferView& input) noexcept {
    if (!deviceMetering_.load(std::memory_order_acquire) || input.channels == nullptr) {
        return;
    }
    const int channels = std::min(input.channelCount, kMaxDeviceInputMeters);
    for (int c = 0; c < channels; ++c) {
        const float* samples = input.channel(c);
        float peak = 0.0f;
        double sum = 0.0;
        for (int i = 0; i < input.frames; ++i) {
            const float v = samples[i];
            peak = std::max(peak, std::abs(v));
            sum += static_cast<double>(v) * static_cast<double>(v);
        }
        detail::DeviceMeterSlot& slot = deviceMeters_[static_cast<std::size_t>(c)];
        slot.peak.store(peak, std::memory_order_relaxed);
        float was = slot.held.load(std::memory_order_relaxed);
        while (peak > was && !slot.held.compare_exchange_weak(was, peak, std::memory_order_relaxed)) {
        }
        slot.rms.store(input.frames > 0 ? static_cast<float>(std::sqrt(sum / input.frames)) : 0.0f,
                       std::memory_order_relaxed);
    }
    deviceInputBlocks_.fetch_add(1, std::memory_order_release);
}

// Audio thread: the view the graph renders into, the main pair's channels. A new
// pair is taken once the old one has faded out (finishMainPair).
host::AudioBufferView GraphDriver::mainPair(const host::AudioBufferView& output) noexcept {
    const int rendered = std::min(kRenderChannels, output.channelCount);
    if (rendered <= 0 || output.channels == nullptr) {
        return output;
    }
    int wanted = mainFirst_.load(std::memory_order_acquire);
    if (!pairFits(wanted, rendered, output.channelCount)) {
        wanted = 0;  // a pair the device lacks: the first two
    }
    if (!pairFits(appliedFirst_, rendered, output.channelCount)) {
        appliedFirst_ = 0;
    }
    if (wanted != appliedFirst_ && pairLevel_ == 0) {
        appliedFirst_ = wanted;
    }
    for (int c = 0; c < rendered; ++c) {
        pairPointers_[static_cast<std::size_t>(c)] = output.channels[appliedFirst_ + c];
    }
    return host::AudioBufferView{pairPointers_.data(), rendered, output.frames};
}

// Audio thread: silence on every channel outside the pair, and the pair's fade
// toward the wanted one (out of the old pair, then into the new).
void GraphDriver::finishMainPair(const host::AudioBufferView& output) noexcept {
    const int rendered = std::min(kRenderChannels, output.channelCount);
    if (rendered <= 0 || output.channels == nullptr) {
        return;
    }
    for (int c = 0; c < output.channelCount; ++c) {
        if (c < appliedFirst_ || c - appliedFirst_ >= rendered) {  // never first + n
            std::fill_n(output.channels[c], output.frames, 0.0f);
        }
    }
    int wanted = mainFirst_.load(std::memory_order_acquire);
    if (!pairFits(wanted, rendered, output.channelCount)) {
        wanted = 0;
    }
    const int fade = options_.fadeFrames;
    const int target = wanted == appliedFirst_ ? fade : 0;
    if (pairLevel_ == fade && target == fade) {
        return;  // steady at full level
    }
    const float scale = 1.0f / static_cast<float>(fade);
    for (int i = 0; i < output.frames; ++i) {
        if (pairLevel_ < target) {
            ++pairLevel_;
        } else if (pairLevel_ > target) {
            --pairLevel_;
        }
        const float gain = static_cast<float>(pairLevel_) * scale;
        for (int c = 0; c < rendered; ++c) {
            output.channels[appliedFirst_ + c][i] *= gain;
        }
    }
}

// Audio thread: the test tone, added to the device output after everything else.
void GraphDriver::addTestTone(const host::AudioBufferView& output) noexcept {
    const std::uint64_t request = toneRequest_.load(std::memory_order_acquire);
    const std::uint64_t generation = request >> kToneShift;
    const std::uint64_t stopped = toneStop_.load(std::memory_order_acquire);
    if (generation != toneGeneration_) {
        if (toneOn_) {
            toneEnd_ = std::min(toneEnd_, tonePosition_ + toneFade_);  // the one sounding fades out first
        } else {
            toneGeneration_ = generation;
            toneFirst_ = static_cast<int>(request & 0xFF);
            toneChannels_ = std::clamp(static_cast<int>((request >> 8) & 0xFF), 1, kRenderChannels);
            tonePosition_ = 0;
            toneEnd_ = toneFrames_;
            toneOn_ = stopped < generation && output.channels != nullptr &&
                      pairFits(toneFirst_, toneChannels_, output.channelCount);
            toneActive_.store(toneOn_, std::memory_order_release);
            toneAdopted_.store(generation, std::memory_order_release);
        }
    }
    if (!toneOn_) {
        return;
    }
    if (stopped >= toneGeneration_) {
        toneEnd_ = std::min(toneEnd_, tonePosition_ + toneFade_);
    }
    if (output.channels != nullptr && pairFits(toneFirst_, toneChannels_, output.channelCount)) {
        float* left = output.channels[toneFirst_];
        float* right = toneChannels_ > 1 ? output.channels[toneFirst_ + 1] : nullptr;  // one channel alone
        const double fade = static_cast<double>(toneFade_);
        for (int i = 0; i < output.frames && tonePosition_ < toneEnd_; ++i, ++tonePosition_) {
            const double k = static_cast<double>(tonePosition_);
            const double envelope = std::min({1.0, k / fade, static_cast<double>(toneEnd_ - tonePosition_) / fade});
            const auto v = static_cast<float>(toneAmplitude_ * envelope * std::sin(toneStep_ * k));
            left[i] += v;
            if (right != nullptr) {
                right[i] += v;
            }
        }
    } else {
        tonePosition_ = toneEnd_;
    }
    if (tonePosition_ >= toneEnd_) {
        toneOn_ = false;
        toneActive_.store(false, std::memory_order_release);
    }
}

}  // namespace siann::realtime
