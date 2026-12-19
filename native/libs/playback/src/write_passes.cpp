// Write passes of the playback engine (m6a-write-passes; architecture spec,
// "Automation", Write modes): the arm state, the capture entries on the
// dispatcher, the commit of each pass from the automationOutbox, the lane-table
// swap that publishes a lane-only revision without a duck, and the release of a
// pass's override once its lanes are live.

#include <algorithm>
#include <climits>
#include <cmath>
#include <set>
#include <utility>

#include "siann/command/automation_pass.hpp"
#include "siann/command/command.hpp"
#include "siann/engine/offline.hpp"
#include "siann/hash/json.hpp"
#include "siann/playback/playback_engine.hpp"

namespace siann::playback {

namespace {

static_assert(graph::SendNode::kLevelMilliDb == graph::TrackFaderNode::kGainMilliDb,
              "a send's level and a fader's gain share one parameter id in the capture entries");

bool isSend(const LaneTargetRef& target) {
    return target.ref.rfind("send:", 0) == 0;
}

std::uint32_t valueParam(const LaneTargetRef& target) {
    return target.param == "pan" ? graph::TrackFaderNode::kPan : graph::TrackFaderNode::kGainMilliDb;
}

std::uint32_t overrideParam(const LaneTargetRef& target) {
    if (isSend(target)) {
        return graph::SendNode::kLevelOverride;
    }
    return target.param == "pan" ? graph::TrackFaderNode::kPanOverride : graph::TrackFaderNode::kGainOverride;
}

realtime::ParamKey valueKey(const LaneTargetRef& target) {
    return realtime::ParamKey{target.ref, valueParam(target)};
}

realtime::ParamKey overrideKey(const LaneTargetRef& target) {
    return realtime::ParamKey{target.ref, overrideParam(target)};
}

model::AutomationTarget modelTarget(const LaneTargetRef& target) {
    return model::AutomationTarget{target.ref, target.param};
}

bool targetExists(const model::Document& document, const LaneTargetRef& target) {
    const auto colon = target.ref.find(':');
    const std::string kind = target.ref.substr(0, colon);
    const std::string id = target.ref.substr(colon + 1);
    if (kind == "track") {
        return document.track(id) != nullptr;
    }
    if (kind == "bus") {
        return document.bus(id) != nullptr;
    }
    if (kind == "send") {
        return document.send(id) != nullptr;
    }
    return kind == "master";  // the master always exists
}

std::optional<double> staticValue(const model::Document& document, const LaneTargetRef& target) {
    if (!targetExists(document, target)) {
        return std::nullopt;
    }
    return static_cast<double>(command::staticTargetValue(document, modelTarget(target)));
}

bool gainLike(const LaneTargetRef& target) {
    return target.param != "pan";
}

// A captured value in the target's integer unit.
std::int32_t pointValue(double value, bool gain) {
    if (gain) {
        if (value <= static_cast<double>(INT32_MIN)) {
            return INT32_MIN;
        }
        return static_cast<std::int32_t>(
            std::llround(std::clamp(value, static_cast<double>(model::Gain::kMinMilliDb),
                                    static_cast<double>(model::Gain::kMaxMilliDb))));
    }
    return static_cast<std::int32_t>(
        std::llround(std::clamp(value, static_cast<double>(model::kPanMin), static_cast<double>(model::kPanMax))));
}

// The difference of a Trim pass at `position`: linear between the kept
// captures, held before the first and after the last; next to a minus infinity
// it steps (the earlier capture's value).
std::int32_t differenceAt(const std::vector<model::AutomationPoint>& kept, std::int64_t position) {
    if (position <= kept.front().position) {
        return kept.front().value;
    }
    if (position >= kept.back().position) {
        return kept.back().value;
    }
    const auto next = std::lower_bound(kept.begin(), kept.end(), position,
                                       [](const model::AutomationPoint& p, std::int64_t t) { return p.position < t; });
    if (next->position == position) {
        return next->value;
    }
    const model::AutomationPoint& a = *(next - 1);
    const model::AutomationPoint& b = *next;
    if (a.value == INT32_MIN || b.value == INT32_MIN) {
        return a.value;
    }
    const double fraction =
        static_cast<double>(position - a.position) / static_cast<double>(b.position - a.position);
    return static_cast<std::int32_t>(
        std::llround(static_cast<double>(a.value) + (static_cast<double>(b.value) - a.value) * fraction));
}

}  // namespace

std::string_view passModeName(PassMode mode) noexcept {
    switch (mode) {
        case PassMode::write: return "write";
        case PassMode::touch: return "touch";
        case PassMode::latch: return "latch";
        case PassMode::off: break;
    }
    return "off";
}

std::vector<ArmedTarget> PlaybackEngine::arm(const std::vector<LaneTargetRef>& targets, PassMode mode, bool trim,
                                             std::string actor) {
    for (const LaneTargetRef& target : targets) {
        if (!command::isPassTarget(modelTarget(target))) {
            throw ArmError("invalid_params", "a lane targets track:<id> or bus:<id> (gain, pan), send:<id> (level) or "
                                             "master:master (gain); " + target.ref + " " + target.param + " is none");
        }
    }
    if (trim && (mode == PassMode::write || mode == PassMode::off)) {
        throw ArmError("invalid_params", "trim arms a Touch or Latch pass");
    }
    const model::Document& document = latest_ ? *latest_ : session_.history().head().document;
    for (const LaneTargetRef& target : targets) {
        if (!targetExists(document, target)) {
            throw ArmError("not_found", "no " + target.ref);
        }
    }
    std::set<LaneTargetRef> next;
    for (const auto& [target, entry] : armed_) {
        (void)entry;
        next.insert(target);
    }
    for (const LaneTargetRef& target : targets) {
        if (mode == PassMode::off) {
            next.erase(target);
        } else {
            next.insert(target);
        }
    }
    if (next.size() > kMaxArmedTargets) {
        throw ArmError("too_many_armed", "at most 64 targets are armed");
    }
    for (const LaneTargetRef& target : targets) {
        const auto before = armed_.find(target);
        if (before != armed_.end() && mode == before->second.mode && trim == before->second.trim) {
            before->second.actor = actor;
            continue;
        }
        if (bindingFor(target) != nullptr) {
            closeBinding(target);  // a new mode ends the running pass
        }
        if (mode == PassMode::off) {
            armed_.erase(target);
            continue;
        }
        armed_[target] = detail::ArmEntry{mode, trim, actor};
        if (mode == PassMode::write || dispatcher_.gestureOpen(valueKey(target))) {
            openBinding(target, mode, trim, actor);
        }
    }
    return armState();
}

std::vector<ArmedTarget> PlaybackEngine::armState() const {
    std::vector<ArmedTarget> out;
    for (const auto& [target, entry] : armed_) {
        out.push_back(ArmedTarget{target, entry.mode, entry.trim});
    }
    return out;
}

std::vector<PassEnded> PlaybackEngine::takeEndedPasses() {
    return std::exchange(ended_, {});
}

detail::PassBinding* PlaybackEngine::bindingFor(const LaneTargetRef& target) {
    for (auto& [passId, binding] : bindings_) {
        (void)passId;
        if (!binding.closed && binding.target == target) {
            return &binding;
        }
    }
    return nullptr;
}

const detail::PassBinding* PlaybackEngine::bindingFor(const LaneTargetRef& target) const {
    for (const auto& [passId, binding] : bindings_) {
        (void)passId;
        if (!binding.closed && binding.target == target) {
            return &binding;
        }
    }
    return nullptr;
}

void PlaybackEngine::openBinding(const LaneTargetRef& target, PassMode mode, bool trim, const std::string& actor) {
    const model::Document& document = latest_ ? *latest_ : session_.history().head().document;
    const double start = staticValue(document, target).value_or(0.0);
    // Trim needs a reading lane with points and a start above minus infinity
    // (spec, Write modes, item 4); otherwise the pass runs untrimmed.
    const model::AutomationLane* lane = document.laneFor(target.ref, target.param);
    const bool trimmed = trim && lane != nullptr && lane->read && !lane->points.empty() &&
                         (!gainLike(target) || start > static_cast<double>(INT32_MIN));
    detail::PassBinding binding;
    binding.passId = nextPassId_++;
    binding.target = target;
    binding.mode = mode;
    binding.trim = trimmed;
    binding.trimAsked = trim;
    binding.startValue = start;
    binding.lastAbsolute = start;
    binding.actor = actor;
    // The override first, then the entry: the dispatcher sends the entry after
    // the values of its entity, so the first capture already hears the pass.
    dispatcher_.holdValue(overrideKey(target),
                          trimmed ? graph::TrackFaderNode::kOverrideTrim : graph::TrackFaderNode::kOverrideAbsolute);
    if (trimmed) {
        dispatcher_.holdValue(valueKey(target), 0.0);  // no difference yet
    }
    dispatcher_.openPass(binding.passId, valueKey(target));
    bindings_.emplace(binding.passId, std::move(binding));
}

void PlaybackEngine::closeBinding(const LaneTargetRef& target) {
    if (detail::PassBinding* binding = bindingFor(target)) {
        dispatcher_.closePass(binding->passId);
        binding->closed = true;
    }
}

void PlaybackEngine::disarmRemoved(const model::Document& document) {
    for (auto it = armed_.begin(); it != armed_.end();) {
        if (targetExists(document, it->first)) {
            ++it;
            continue;
        }
        closeBinding(it->first);
        it = armed_.erase(it);
    }
}

bool PlaybackEngine::swapLaneTables(const model::Document& before, const model::Document& after) {
    if (driver_.laneSwapInFlight()) {
        return false;  // one swap at a time: this revision compiles instead
    }
    std::set<std::string> refs;
    for (const model::DiffEntry& entry : model::diff(before, after)) {
        for (const model::Document* document : {&before, &after}) {
            if (const model::AutomationLane* lane = document->automationLane(entry.entity.id)) {
                refs.insert(lane->target.ref);
            }
        }
    }
    const std::map<std::string, engine::TargetCurves> automation = engine::flattenAutomation(after);
    auto table = std::make_unique<realtime::LaneTable>();
    table->epoch = driver_.liveEpoch();
    for (const std::string& ref : refs) {
        if (ref.rfind("plugin_slot:", 0) == 0) {
            return false;  // a PluginNode takes its lanes when it is built (m6a-precision): compile
        }
        const auto slot = slots_.find(ref);
        if (slot == slots_.end()) {
            return false;  // no node for it in the live graph: compile
        }
        table->entries.emplace_back(slot->second, engine::faderLanes(automation, ref));
    }
    if (!driver_.swapLanes(std::move(table))) {
        return false;
    }
    lastSwap_ = driver_.laneSwapsSent();
    return true;
}

void PlaybackEngine::takeAutomation() {
    realtime::AutomationRecord record;
    while (driver_.popAutomation(record)) {
        const auto found = bindings_.find(record.passId);
        if (found == bindings_.end()) {
            continue;
        }
        detail::PassBinding& binding = found->second;
        if (!record.end) {
            if (!binding.running || record.pass != binding.pass) {
                binding.pass = record.pass;
                binding.points.clear();
                binding.captured = 0;
                binding.running = true;
            }
            // Equal positions collapse: captured positions strictly increase.
            if (!binding.points.empty() && record.sample <= binding.points.back().first) {
                binding.points.back().second = record.value;
            } else {
                binding.points.emplace_back(record.sample, record.value);
            }
            ++binding.captured;
            continue;
        }
        if (record.pass != 0 && record.pass == binding.pass && binding.running) {
            commitPass(binding, record.sample, record.thinned);
        }
        binding.running = false;
        binding.points.clear();
        if (record.reason == realtime::PassEnd::closed) {
            binding.gone = true;
        } else if (record.reason == realtime::PassEnd::stopped && binding.mode == PassMode::latch && !binding.closed &&
                   !dispatcher_.gestureOpen(valueKey(binding.target))) {
            closeBinding(binding.target);  // Latch holds its value until transport stop
        }
    }
}

void PlaybackEngine::commitPass(detail::PassBinding& binding, std::int64_t lastFrame, std::uint64_t thinned) {
    if (binding.points.empty()) {
        return;  // no block was processed: nothing to commit
    }
    const LaneTargetRef& target = binding.target;
    const bool gain = gainLike(target);
    std::vector<model::AutomationPoint> captured;
    captured.reserve(binding.points.size());
    for (const auto& [sample, value] : binding.points) {
        captured.push_back(model::AutomationPoint{sample, pointValue(value, gain)});
    }
    const std::vector<model::AutomationPoint> kept = command::thinPass(captured, target.param);
    const model::Document& document = gestureDocument();
    const model::AutomationTarget lane = modelTarget(target);
    std::vector<model::AutomationPoint> points = kept;
    const std::int64_t start = kept.front().position;
    const std::int64_t end = std::max(lastFrame, kept.back().position);
    if (binding.trim) {
        // Trim converts to absolute values against the old lane, at each kept
        // capture and each old point inside the range (spec, Write modes, item 8).
        std::set<std::int64_t> positions;
        for (const model::AutomationPoint& point : kept) {
            positions.insert(point.position);
        }
        if (const model::AutomationLane* old = document.laneFor(target.ref, target.param)) {
            for (const model::AutomationPoint& point : old->points) {
                if (point.position >= start && point.position <= end) {
                    positions.insert(point.position);
                }
            }
        }
        points.clear();
        for (const std::int64_t position : positions) {
            const std::int32_t old = command::oldCurveValue(document, lane, position);
            const std::int32_t difference = differenceAt(kept, position);
            std::int32_t value = INT32_MIN;
            if (old != INT32_MIN && difference != INT32_MIN) {
                value = pointValue(static_cast<double>(old) + static_cast<double>(difference), gain);
            }
            points.push_back(model::AutomationPoint{position, value});
        }
    }
    PassEnded ended;
    ended.target = target;
    ended.mode = binding.mode;
    ended.trim = binding.trim;
    ended.captured = binding.captured;
    ended.thinned = thinned + (captured.size() - kept.size());
    try {
        ended.laneId = command::passLaneId(document, lane);
        json::Array pointArray;
        for (const model::AutomationPoint& point : points) {
            pointArray.push_back(json::Value(json::Object{{"position", json::Value(std::to_string(point.position))},
                                                          {"value", json::Value(static_cast<double>(point.value))}}));
        }
        json::Object op{{"op", json::Value("automation.write_pass")},
                        {"laneId", json::Value(ended.laneId)},
                        {"target", json::Value(json::Object{{"ref", json::Value(target.ref)},
                                                            {"param", json::Value(target.param)}})},
                        {"start", json::Value(std::to_string(start))},
                        {"end", json::Value(std::to_string(end))},
                        {"points", json::Value(std::move(pointArray))},
                        {"mode", json::Value(std::string(passModeName(binding.mode)))}};
        if (binding.trim) {
            op.emplace_back("trim", json::Value(true));
        }
        const command::Command writePass = command::Command::fromJson(json::Value(std::move(op)));
        if (gestureBranch_ && !session_.history().isOpen(*gestureBranch_)) {
            throw command::CommandError("audition_not_found", "the proposal branch " + *gestureBranch_ +
                                                                  " heard for this pass is closed");
        }
        const command::Revision& revision =
            gestureBranch_ ? session_.commitOn(*gestureBranch_, {writePass}, binding.actor, passTime())
                           : session_.commit({writePass}, binding.actor, passTime());
        ended.revision = revision.envelope.id;
        ended.branch = revision.branch;
        const model::Document committed = revision.document;
        // The pass's revision is what is heard next: its lanes reach the live graph.
        update(committed);
        binding.swapAfter = lastSwap_;
    } catch (const command::CommandError& error) {
        ended.revision.reset();
        ended.error = error.code();
        ended.errorMessage = error.what();
    }
    ended_.push_back(std::move(ended));
}

void PlaybackEngine::releaseOverrides() {
    const bool settled = !pendingDoc_ && !prepared_ && !driver_.transitionInFlight();
    for (auto it = bindings_.begin(); it != bindings_.end();) {
        const detail::PassBinding& binding = it->second;
        if (!binding.gone || !settled || driver_.laneSwapsDone() < binding.swapAfter) {
            ++it;
            continue;
        }
        const LaneTargetRef target = binding.target;
        it = bindings_.erase(it);
        if (bindingFor(target) != nullptr) {
            continue;  // a newer entry on the target holds the override
        }
        // The lanes of the pass are live: the node reads them again.
        dispatcher_.releaseValue(overrideKey(target));
        dispatcher_.releaseValue(valueKey(target));
        dispatcher_.setParameter(overrideKey(target), graph::TrackFaderNode::kOverrideOff, 0);
        if (!dispatcher_.gestureOpen(valueKey(target))) {
            if (const std::optional<double> value = latest_ ? staticValue(*latest_, target) : std::nullopt) {
                dispatcher_.setParameter(valueKey(target), *value, 0);
            }
        }
    }
}

std::string PlaybackEngine::passTime() const {
    return options_.clock ? options_.clock() : std::string("1970-01-01T00:00:00Z");
}

}  // namespace siann::playback
