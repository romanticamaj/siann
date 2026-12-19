#include "siann/realtime/control_dispatcher.hpp"

#include <algorithm>
#include <iterator>
#include <set>

namespace siann::realtime {

void ControlDispatcher::setParameter(const ParamKey& key, double value, int rampFrames) {
    std::lock_guard lock(mutex_);
    pending_[key] = Pending{value, rampFrames};
    if (const auto held = held_.find(key); held != held_.end()) {
        held->second = value;
    }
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
        passOps_.push_back(PassOp{passId, key, PassAction::rebind, {}});
    }
    for (const auto& [key, gesture] : gestures_) {
        if (gesture.value) {
            pending_[key] = Pending{*gesture.value, 0};
        }
    }
}

std::size_t ControlDispatcher::tick() {
    // Pushing never waits (a full queue keeps the change here), so the lock is
    // held throughout.
    std::lock_guard lock(mutex_);
    // Latest value wins: the driver hands over the newest metered block
    // (superseded blocks never arrive). Samples of an older graph are dropped.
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
    // Closes first (a value given after one waits for it), then the values,
    // then the commands that waited for those.
    std::size_t pushed = sendPassOps();
    pushed += sendValues();
    pushed += sendPassOps();
    return pushed;
}

std::size_t ControlDispatcher::sendValues() {
    std::size_t pushed = 0;
    for (auto it = pending_.begin(); it != pending_.end();) {
        const auto slot = slots_.find(it->first.entity);
        // Not addressable in this graph yet, after a close that is still to be
        // sent, or no room: it stays.
        if (slot == slots_.end() || closeQueued(it->first.entity) ||
            !driver_.pushParam(
                ParamChange{epoch_, slot->second, it->first.paramId, it->second.value, it->second.rampFrames})) {
            ++it;
            continue;
        }
        ++pushed;
        it = pending_.erase(it);
    }
    return pushed;
}

bool ControlDispatcher::closeQueued(const std::string& entity) const {
    return std::any_of(passOps_.begin(), passOps_.end(), [&entity](const PassOp& op) {
        return op.action == PassAction::close && op.key.entity == entity;
    });
}

std::size_t ControlDispatcher::sendPassOps() {
    std::size_t pushed = 0;
    std::set<std::string> blocked;  // an entity's commands keep their order
    for (auto it = passOps_.begin(); it != passOps_.end();) {
        const std::string& entity = it->key.entity;
        const bool closeFollows = std::any_of(std::next(it), passOps_.end(), [&entity](const PassOp& op) {
            return op.action == PassAction::close && op.key.entity == entity;
        });
        if (blocked.count(entity) != 0 || !sendPassOp(*it, closeFollows, pushed)) {
            blocked.insert(entity);
            ++it;
        } else {
            it = passOps_.erase(it);
        }
    }
    return pushed;
}

bool ControlDispatcher::sendPassOp(PassOp& op, bool closeFollows, std::size_t& pushed) {
    const auto slot = slots_.find(op.key.entity);
    if (slot == slots_.end()) {
        if (op.action != PassAction::close) {
            return false;  // not addressable in this graph yet
        }
        op.before.clear();  // no node takes them any more
    }
    // After the values of the entity given before it (the override included).
    // With a close behind it those are in `before`; what is pending is later.
    if (op.action != PassAction::close && !closeFollows &&
        std::any_of(pending_.begin(), pending_.end(),
                    [&op](const auto& entry) { return entry.first.entity == op.key.entity; })) {
        return false;
    }
    while (!op.before.empty()) {
        const auto& [key, value] = *op.before.begin();
        if (!driver_.pushParam(ParamChange{epoch_, slot->second, key.paramId, value.value, value.rampFrames})) {
            return false;
        }
        ++pushed;
        op.before.erase(op.before.begin());
    }
    const graph::NodeId node = slot != slots_.end() ? slot->second : 0;
    return driver_.pushPass(PassCommand{op.passId, epoch_, node, op.key.paramId, op.action});  // full: the next tick
}

void ControlDispatcher::openPass(std::uint32_t passId, const ParamKey& key) {
    std::lock_guard lock(mutex_);
    openPasses_[passId] = key;
    passOps_.push_back(PassOp{passId, key, PassAction::open, {}});
}

bool ControlDispatcher::closePass(std::uint32_t passId) {
    std::lock_guard lock(mutex_);
    const auto open = openPasses_.find(passId);
    if (open == openPasses_.end()) {
        return true;
    }
    const ParamKey key = open->second;
    openPasses_.erase(open);
    const bool unsent = std::any_of(passOps_.begin(), passOps_.end(), [passId](const PassOp& op) {
        return op.passId == passId && op.action == PassAction::open;
    });
    if (unsent) {
        for (const PassOp& op : passOps_) {
            if (op.passId == passId) {
                pending_.insert(op.before.begin(), op.before.end());  // a newer value wins
            }
        }
        std::erase_if(passOps_, [passId](const PassOp& op) { return op.passId == passId; });
        return false;
    }
    passOps_.push_back(PassOp{passId, key, PassAction::close, {}});
    // The entity's values given so far belong before its commands queued after
    // its previous close: the first of them carries them.
    PassOp* carrier = &passOps_.back();
    for (auto it = std::next(passOps_.rbegin()); it != passOps_.rend(); ++it) {
        if (it->key.entity != key.entity) {
            continue;
        }
        if (it->action == PassAction::close) {
            break;
        }
        carrier = &*it;
    }
    for (auto it = pending_.begin(); it != pending_.end();) {
        if (it->first.entity == key.entity) {
            carrier->before[it->first] = it->second;
            it = pending_.erase(it);
        } else {
            ++it;
        }
    }
    return true;
}

void ControlDispatcher::holdValue(const ParamKey& key, double value) {
    std::lock_guard lock(mutex_);
    held_[key] = value;
    pending_[key] = Pending{value, 0};
}

void ControlDispatcher::releaseValue(const ParamKey& key) {
    std::lock_guard lock(mutex_);
    held_.erase(key);
    pending_.erase(key);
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
