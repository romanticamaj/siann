#include "siann/realtime/control_dispatcher.hpp"

#include <algorithm>
#include <vector>

namespace siann::realtime {

void ControlDispatcher::setParameter(const ParamKey& key, double value, int rampFrames) {
    std::lock_guard lock(mutex_);
    pending_[key] = Pending{value, rampFrames};
}

void ControlDispatcher::beginGesture(const ParamKey& key) {
    std::lock_guard lock(mutex_);
    gestures_[key] = Gesture{};
}

void ControlDispatcher::updateGesture(const ParamKey& key, double value, int rampFrames) {
    std::lock_guard lock(mutex_);
    auto it = gestures_.find(key);
    if (it == gestures_.end()) {
        it = gestures_.emplace(key, Gesture{}).first;  // an update implies a gesture
    }
    it->second.value = value;
    pending_[key] = Pending{value, rampFrames};
}

std::optional<double> ControlDispatcher::endGesture(const ParamKey& key) {
    std::lock_guard lock(mutex_);
    const auto it = gestures_.find(key);
    if (it == gestures_.end()) {
        return std::nullopt;
    }
    const std::optional<double> value = it->second.value;
    gestures_.erase(it);
    return value;
}

void ControlDispatcher::graphPublished(std::uint64_t epoch, std::map<std::string, graph::NodeId> slots,
                                       std::map<std::string, graph::NodeId> meterSlots) {
    std::lock_guard lock(mutex_);
    epoch_ = epoch;
    slots_ = std::move(slots);
    meterEntities_.clear();
    for (auto& [entity, slot] : meterSlots) {
        meterEntities_[slot] = entity;
    }
    meters_.clear();  // slots of the old graph mean nothing in the new one
    // The new graph was compiled from the document, which does not contain
    // held values (m6a-write-passes) nor values held by open gestures: re-send
    // them with the new epoch, a gesture's last.
    for (const auto& [key, value] : held_) {
        pending_[key] = Pending{value, 0};
    }
    // Open capture entries follow their nodes into the new graph.
    for (const auto& [passId, key] : openPasses_) {
        passOps_.push_back(PassOp{passId, key, PassAction::rebind});
    }
    for (const auto& [key, gesture] : gestures_) {
        if (gesture.value) {
            pending_[key] = Pending{*gesture.value, 0};
        }
    }
}

std::size_t ControlDispatcher::tick() {
    std::vector<std::pair<ParamKey, ParamChange>> batch;
    {
        std::lock_guard lock(mutex_);
        // Latest value wins: the driver hands over the newest metered block
        // (superseded blocks never arrive). Samples of an older graph are
        // dropped.
        MeterSample sample;
        while (driver_.popMeter(sample)) {
            if (sample.epoch != epoch_) {
                continue;
            }
            const auto entity = meterEntities_.find(sample.slot);
            if (entity == meterEntities_.end()) {
                continue;
            }
            meters_.insert_or_assign(entity->second, sample);
            meterPlayhead_ = sample.blockStart;  // in arrival order, so a locate back shows
        }
        for (auto it = pending_.begin(); it != pending_.end();) {
            const auto slot = slots_.find(it->first.entity);
            if (slot == slots_.end()) {
                ++it;  // not addressable in this graph yet; keep it
                continue;
            }
            batch.push_back({it->first, ParamChange{epoch_, slot->second, it->first.paramId, it->second.value,
                                                    it->second.rampFrames}});
            it = pending_.erase(it);
        }
    }
    std::size_t pushed = 0;
    std::vector<std::pair<ParamKey, ParamChange>> unsent;
    for (const auto& [key, change] : batch) {
        if (driver_.pushParam(change)) {
            ++pushed;
        } else {
            unsent.push_back({key, change});
        }
    }
    {
        std::lock_guard lock(mutex_);
        for (const auto& [key, change] : unsent) {
            // A newer value may have arrived meanwhile; it wins.
            pending_.try_emplace(key, Pending{change.value, change.rampFrames});
        }
        sendPassOps();
    }
    return pushed;
}

void ControlDispatcher::sendPassOps() {
    while (!passOps_.empty()) {
        const PassOp& op = passOps_.front();
        // After any value of the entity still pending (the override included).
        const bool waiting = std::any_of(pending_.begin(), pending_.end(), [&op](const auto& entry) {
            return entry.first.entity == op.key.entity;
        });
        if (waiting) {
            return;
        }
        const auto slot = slots_.find(op.key.entity);
        if (slot == slots_.end() && op.action != PassAction::close) {
            return;  // not addressable in this graph yet
        }
        const graph::NodeId node = slot != slots_.end() ? slot->second : 0;
        if (!driver_.pushPass(PassCommand{op.passId, epoch_, node, op.key.paramId, op.action})) {
            return;  // full: retried on the next tick
        }
        passOps_.pop_front();
    }
}

void ControlDispatcher::openPass(std::uint32_t passId, const ParamKey& key) {
    std::lock_guard lock(mutex_);
    openPasses_[passId] = key;
    passOps_.push_back(PassOp{passId, key, PassAction::open});
}

void ControlDispatcher::closePass(std::uint32_t passId) {
    std::lock_guard lock(mutex_);
    const auto it = openPasses_.find(passId);
    if (it == openPasses_.end()) {
        return;
    }
    passOps_.push_back(PassOp{passId, it->second, PassAction::close});
    openPasses_.erase(it);
}

void ControlDispatcher::holdValue(const ParamKey& key, double value) {
    std::lock_guard lock(mutex_);
    held_[key] = value;
    pending_[key] = Pending{value, 0};
}

void ControlDispatcher::releaseValue(const ParamKey& key) {
    std::lock_guard lock(mutex_);
    held_.erase(key);
}

std::size_t ControlDispatcher::pendingPassCommands() const {
    std::lock_guard lock(mutex_);
    return passOps_.size();
}

std::size_t ControlDispatcher::pendingCount() const {
    std::lock_guard lock(mutex_);
    return pending_.size();
}

bool ControlDispatcher::gestureOpen(const ParamKey& key) const {
    std::lock_guard lock(mutex_);
    return gestures_.count(key) != 0;
}

std::optional<MeterSample> ControlDispatcher::meter(const std::string& entity) const {
    std::lock_guard lock(mutex_);
    const auto it = meters_.find(entity);
    if (it == meters_.end()) {
        return std::nullopt;
    }
    return it->second;
}

std::int64_t ControlDispatcher::meterPlayhead() const {
    std::lock_guard lock(mutex_);
    return meterPlayhead_;
}

}  // namespace siann::realtime
