#include "siann/realtime/transport.hpp"

#include <stdexcept>

namespace siann::realtime {

Transport::Transport(GraphDriver& driver, Butler& butler, Options options)
    : driver_(driver), butler_(butler), options_(options) {
    if (options_.readyTimeout.count() < 0) {
        throw std::invalid_argument("readyTimeout must not be negative");
    }
}

void Transport::locate(std::int64_t target) {
    std::lock_guard lock(mutex_);
    const bool play = pending_ && pending_->play;
    const CountIn countIn = pending_ ? pending_->countIn : CountIn{};
    pending_ = Pending{++generation_, target, play, std::nullopt, countIn};
    butler_.seek(generation_, target);
}

void Transport::play() {
    play(std::nullopt, CountIn{});
}

void Transport::play(std::optional<std::int64_t> from, CountIn countIn) {
    std::lock_guard lock(mutex_);
    if (playingLocked()) {
        return;
    }
    if (pending_ && (!from || *from == pending_->target)) {
        pending_->play = true;  // the pending locate carries the start
        pending_->countIn = countIn;
        return;
    }
    pending_ = Pending{++generation_, from.value_or(positionLocked()), true, std::nullopt, countIn};
    butler_.seek(generation_, pending_->target);
}

void Transport::stop() {
    std::lock_guard lock(mutex_);
    if (pending_) {
        pending_->play = false;  // still a locate, no longer a start
    }
    if (sent_) {
        sent_->play = false;
    }
    driver_.pause(sent_ ? sent_->generation : 0);
}

void Transport::setCycle(bool enabled) {
    std::lock_guard lock(mutex_);
    cycle_ = enabled;
}

bool Transport::cycle() const {
    std::lock_guard lock(mutex_);
    return cycle_;
}

void Transport::setRegion(std::optional<std::pair<std::int64_t, std::int64_t>> region) {
    std::lock_guard lock(mutex_);
    if (region && region->first >= region->second) {
        region.reset();
    }
    region_ = region;
}

void Transport::setLoopOverride(std::optional<std::pair<std::int64_t, std::int64_t>> range) {
    std::lock_guard lock(mutex_);
    if (range && range->first >= range->second) {
        range.reset();
    }
    loopOverride_ = range;
}

std::size_t Transport::tick(std::chrono::steady_clock::time_point now) {
    std::lock_guard lock(mutex_);
    const std::size_t sent = sendPendingLocked(now);
    tickCycleLocked();
    return sent;
}

void Transport::tickCycleLocked() {
    // A user locate is waiting or on its way: no wrap until it has landed, and
    // no seek that would replace it at the butler.
    const bool locating = pending_.has_value() || sentUnapplied();
    const auto range = loopOverride_ ? loopOverride_ : cycle_ ? region_ : std::nullopt;
    if (!range || locating) {
        if (armed_ && driver_.pushCycle(CycleCommand{})) {
            armed_.reset();
        }
        return;
    }
    const auto [left, right] = *range;
    const bool current = armed_ && armed_->left == left && armed_->right == right &&
                         driver_.appliedLocate() < armed_->generation;
    if (current) {
        return;  // armed and not yet used
    }
    // Arm the next wrap: the butler prepares the left locator in the free slot.
    const std::uint64_t generation = generation_ + 1;
    if (!driver_.pushCycle(CycleCommand{true, left, right, generation})) {
        return;  // full: retry on the next tick
    }
    generation_ = generation;
    butler_.seek(generation, left);
    armed_ = Armed{generation, left, right};
}

std::size_t Transport::sendPendingLocked(std::chrono::steady_clock::time_point now) {
    if (!pending_) {
        return 0;
    }
    if (!pending_->seenAt) {
        pending_->seenAt = now;
    }
    const bool ready = butler_.ready(pending_->generation);
    const bool late = !ready && now - *pending_->seenAt >= options_.readyTimeout;
    if (!ready && !late) {
        return 0;
    }
    if (!driver_.pushLocate(TransportCommand{pending_->generation, pending_->target, pending_->play,
                                             pending_->play ? pending_->countIn : CountIn{}})) {
        return 0;  // transportInbox full: retry on the next tick
    }
    if (late) {
        ++lateLocates_;
    }
    sent_ = Sent{pending_->generation, pending_->target, pending_->play};
    pending_.reset();
    return 1;
}

bool Transport::sentUnapplied() const noexcept {
    return sent_ && driver_.appliedLocate() < sent_->generation;
}

bool Transport::playingLocked() const noexcept {
    return driver_.playing() || driver_.countingIn() || (pending_ && pending_->play) ||
           (sentUnapplied() && sent_->play);
}

std::int64_t Transport::positionLocked() const noexcept {
    if (pending_) {
        return pending_->target;
    }
    if (sentUnapplied()) {
        return sent_->target;
    }
    return driver_.playhead();
}

bool Transport::playing() const {
    std::lock_guard lock(mutex_);
    return playingLocked();
}

std::int64_t Transport::position() const {
    std::lock_guard lock(mutex_);
    return positionLocked();
}

std::uint64_t Transport::generation() const {
    std::lock_guard lock(mutex_);
    return generation_;
}

bool Transport::pendingLocate() const {
    std::lock_guard lock(mutex_);
    return pending_.has_value();
}

std::uint64_t Transport::lateLocates() const {
    std::lock_guard lock(mutex_);
    return lateLocates_;
}

Transport::Status Transport::status() const {
    std::lock_guard lock(mutex_);
    return Status{playingLocked(), positionLocked(), generation_, pending_.has_value(), lateLocates_,
                  butler_.underruns()};
}

}  // namespace siann::realtime
