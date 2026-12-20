#include "siann/realtime/midi_inbox.hpp"

#include <stdexcept>
#include <string>

namespace siann::realtime {

namespace {

constexpr std::int64_t kSecond = 1'000'000'000;
constexpr std::uint32_t kAllChannels = 0xFFFF;
constexpr std::uint8_t kAllNotesOff = 123;

}  // namespace

void MidiInbox::push(const host::MidiInputEvent& event) noexcept {
    const std::uint8_t status = event.bytes[0];
    const std::uint8_t kind = status & 0xF0;
    if (kind < 0x80 || kind == 0xF0) {
        return;
    }
    const int length = kind == 0xC0 || kind == 0xD0 ? 2 : 3;
    if (event.length < length || event.bytes[1] > 0x7F || (length == 3 && event.bytes[2] > 0x7F)) {
        return;
    }
    if (!queue_.push(event)) {
        drops_.fetch_add(1, std::memory_order_relaxed);
        droppedChannels_.fetch_or(1u << (status & 0x0F), std::memory_order_acq_rel);
    }
}

void MidiInputBank::set(int port, std::shared_ptr<MidiInbox> inbox) {
    if (port < 0 || port >= kPorts) {
        throw std::invalid_argument("no MIDI input port " + std::to_string(port));
    }
    Port& p = ports_[static_cast<std::size_t>(port)];
    MidiInbox* const wanted = inbox.get();
    if (wanted != nullptr) {
        if (p.pending.empty()) {
            // No callback reads these before it has adopted an inbox.
            p.pending.resize(kPendingRoom);
            p.block.resize(kPendingRoom);
        }
        if (std::find(owned_.begin(), owned_.end(), inbox) == owned_.end()) {
            owned_.push_back(std::move(inbox));
        }
    }
    p.wanted.store(wanted);
}

void MidiInputBank::reclaim() {
    std::erase_if(owned_, [this](const std::shared_ptr<MidiInbox>& inbox) {
        return std::none_of(ports_.begin(), ports_.end(), [&inbox](const Port& port) {
            // Sequentially consistent, as adopt(): either this sees the audio side's
            // claim, or the audio side sees that the inbox is not wanted any more.
            return port.wanted.load() == inbox.get() || port.inUse.load() == inbox.get();
        });
    });
}

void MidiInputBank::adopt() noexcept {
    for (Port& port : ports_) {
        MidiInbox* wanted = port.wanted.load();
        if (wanted == port.active) {
            continue;
        }
        port.inUse.store(wanted);
        if (port.wanted.load() != wanted) {
            wanted = nullptr;  // changed meanwhile, maybe already freed: the next callback takes it
            port.inUse.store(nullptr);
        }
        if (port.active != nullptr) {
            port.count = 0;
            port.owed = 0;
            endChannels(port, kAllChannels, rendered_);
        }
        port.active = wanted;
    }
}

void MidiInputBank::start(std::int64_t sessionRate, std::int64_t deviceRate, int leadFrames) {
    adopt();
    for (Port& port : ports_) {
        const auto owe = [&port](std::uint8_t status) { port.owed |= 1u << (status & 0x0F); };
        for (std::size_t i = 0; i < port.count; ++i) {
            owe(port.pending[port.first + i].status);
        }
        port.first = 0;
        port.count = 0;
        port.lastAt = 0;
        if (port.active == nullptr) {
            continue;
        }
        port.owed |= port.active->takeDroppedChannels();
        // At most one inbox of them: its device may push on meanwhile.
        for (std::size_t i = port.active->capacity(); i > 0 && port.active->front() != nullptr; --i) {
            owe(port.active->front()->bytes[0]);
            port.active->pop();
        }
    }
    sessionRate_ = std::max<std::int64_t>(sessionRate, 1);
    deviceRate_ = std::max<std::int64_t>(deviceRate, 1);
    lead_ = leadFrames;
    deviceFrames_ = 0;
    rendered_ = 0;
    first_ = true;
}

void MidiInputBank::add(Port& port, std::int64_t at, const Pending& event) noexcept {
    if (port.first + port.count == port.pending.size()) {
        std::move(port.pending.begin() + static_cast<std::ptrdiff_t>(port.first), port.pending.end(),
                  port.pending.begin());
        port.first = 0;
    }
    if (port.count == port.pending.size()) {
        return;  // callers keep room
    }
    port.lastAt = std::max({at, port.lastAt, rendered_});
    Pending& slot = port.pending[port.first + port.count++];
    slot = event;
    slot.at = port.lastAt;
}

void MidiInputBank::endChannels(Port& port, std::uint32_t channels, std::int64_t at) noexcept {
    for (std::uint32_t channel = 0; channel < kChannels; ++channel) {
        if ((channels >> channel & 1u) != 0) {
            add(port, at, Pending{0, static_cast<std::uint8_t>(0xB0u | channel), kAllNotesOff, 0});
        }
    }
}

void MidiInputBank::drain(Port& port, std::int64_t now, std::int64_t prev, std::int64_t start,
                          std::int64_t frames) noexcept {
    MidiInbox& inbox = *port.active;
    port.owed |= inbox.takeDroppedChannels();
    bool emptied = false;
    while (port.count < kPending) {
        const host::MidiInputEvent* const next = inbox.front();
        if (next == nullptr) {
            emptied = true;
            break;
        }
        const std::int64_t time = next->hostTimeNanos;
        if (time >= now && port.owed == 0) {
            break;
        }
        std::int64_t offset = 0;
        if (time < prev) {
            inbox.countLate();
        } else {
            // Nearest sample. Bounded first, so a wild time stamp cannot overflow.
            const std::int64_t delta = std::min(time - prev, 1'000 * kSecond);
            offset = std::clamp<std::int64_t>((delta * sessionRate_ + kSecond / 2) / kSecond, 0,
                                              std::max<std::int64_t>(frames - 1, 0));
        }
        add(port, start + offset + lead_,
            Pending{0, next->bytes[0], next->bytes[1], next->length > 2 ? next->bytes[2] : std::uint8_t{0}});
        inbox.pop();
    }
    if (emptied && port.owed != 0) {
        endChannels(port, std::exchange(port.owed, 0u), port.lastAt);
    }
}

void MidiInputBank::begin(std::int64_t now, int deviceFrames) noexcept {
    adopt();
    const std::int64_t prev = first_ ? now - std::int64_t{deviceFrames} * kSecond / deviceRate_ : prev_;
    const std::int64_t start = deviceFrames_ * sessionRate_ / deviceRate_;
    deviceFrames_ += deviceFrames;
    const std::int64_t frames = deviceFrames_ * sessionRate_ / deviceRate_ - start;
    for (Port& port : ports_) {
        // What start() discarded is owed before anything new, on a port just closed too.
        if (first_ && port.owed != 0) {
            endChannels(port, std::exchange(port.owed, 0u), rendered_);
        }
        if (port.active != nullptr) {
            drain(port, now, prev, start, frames);
        }
    }
    prev_ = now;
    first_ = false;
}

const graph::MidiInputBlock* MidiInputBank::span(int frames) noexcept {
    const std::int64_t end = rendered_ + frames;
    for (std::size_t p = 0; p < ports_.size(); ++p) {
        Port& port = ports_[p];
        std::size_t taken = 0;
        while (taken < port.count && port.pending[port.first + taken].at < end) {
            const Pending& event = port.pending[port.first + taken];
            port.block[taken] =
                host::midiEvent(static_cast<int>(event.at - rendered_), event.status, event.data1, event.data2);
            ++taken;
        }
        port.first += taken;
        port.count -= taken;
        if (port.count == 0) {
            port.first = 0;
        }
        out_.ports[p] = {port.block.data(), taken};
    }
    rendered_ = end;
    return &out_;
}

}  // namespace siann::realtime
