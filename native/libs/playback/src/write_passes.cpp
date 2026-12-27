// Write passes of the playback engine (m6a-write-passes; architecture spec,
// "Automation", Write modes): the arm state, the capture entries on the
// dispatcher, the commit of each pass from the automationOutbox, and the lane
// tables that publish lane-only revisions without a duck and end a pass's
// override in the block its lanes are heard from.

#include <algorithm>
#include <climits>
#include <cmath>
#include <exception>
#include <initializer_list>
#include <memory>
#include <set>
#include <utility>

#include "siann/command/automation_pass.hpp"
#include "siann/command/command.hpp"
#include "siann/engine/offline.hpp"
#include "siann/hash/json.hpp"
#include "siann/playback/playback_engine.hpp"

namespace siann::playback {

double detail::channelValue(const PassBinding& binding, double value) {
    if (!binding.trim) {
        return value;
    }
    return value <= static_cast<double>(INT32_MIN) ? static_cast<double>(INT32_MIN) : value - binding.startValue;
}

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
        closeBinding(target);  // a new mode ends the running pass
        waiting_.erase(target);
        if (mode == PassMode::off) {
            armed_.erase(target);
            continue;
        }
        armed_[target] = detail::ArmEntry{mode, trim, actor};
        if (mode == PassMode::write || dispatcher_.gestureOpen(valueKey(target))) {
            openEntry(target, mode, trim, actor);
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

bool PlaybackEngine::hasBinding(const LaneTargetRef& target) const {
    return std::any_of(bindings_.begin(), bindings_.end(),
                       [&target](const auto& entry) { return entry.second.target == target; });
}

bool PlaybackEngine::trimHeld(const LaneTargetRef& target) const {
    return std::any_of(bindings_.begin(), bindings_.end(), [&target](const auto& entry) {
        return entry.second.trim && entry.second.target == target;
    });
}

bool PlaybackEngine::rolling() const {
    return driver_.playing() && driver_.state() == realtime::DriverState::realtime;
}

void PlaybackEngine::setStaticValue(const realtime::ParamKey& key, double value) {
    for (const auto& [passId, binding] : bindings_) {
        (void)passId;
        if (!(valueKey(binding.target) == key)) {
            continue;
        }
        if (binding.trim) {
            return;  // the parameter carries a difference; the release sets the document's value
        }
        const bool held = binding.closed || binding.holding || dispatcher_.gestureOpen(key);
        if (held && rolling()) {
            return;  // the pass's value is what is heard and captured
        }
    }
    dispatcher_.setParameter(key, value, 0);
}

void PlaybackEngine::openEntry(const LaneTargetRef& target, PassMode mode, bool trim, const std::string& actor) {
    // An entry with Trim takes its reference, and the parameter its first
    // difference, only once the earlier entry's lanes are heard; and the
    // parameter carries an earlier Trim entry's difference until then.
    if (hasBinding(target) && (trim || trimHeld(target))) {
        waiting_[target] = detail::WaitingEntry{mode, trim, actor, std::nullopt};
        return;
    }
    openBinding(target, mode, trim, actor);
}

void PlaybackEngine::openWaiting() {
    for (auto it = waiting_.begin(); it != waiting_.end();) {
        if (hasBinding(it->first)) {
            ++it;
            continue;
        }
        const LaneTargetRef target = it->first;
        const detail::WaitingEntry entry = std::move(it->second);
        it = waiting_.erase(it);
        const bool gesture = dispatcher_.gestureOpen(valueKey(target));
        if (entry.mode != PassMode::write && !gesture && !(entry.held && rolling())) {
            continue;  // a Latch whose gesture ended, and then the transport stopped
        }
        openBinding(target, entry.mode, entry.trim, entry.actor);
        if (entry.held && !gesture) {
            detail::PassBinding& binding = *bindingFor(target);
            dispatcher_.holdValue(valueKey(target), detail::channelValue(binding, *entry.held));
            binding.holding = true;
        }
    }
}

void PlaybackEngine::openBinding(const LaneTargetRef& target, PassMode mode, bool trim, const std::string& actor) {
    // The values heard: a heard plan preview's, as a gesture starts from them
    // (m5c-engine-audition-ticked); the pass still commits where gestures do.
    const model::Document& document = gestureValueDocument();
    const double start = staticValue(document, target).value_or(0.0);
    // Trim needs a reading lane with points and a start above minus infinity
    // (spec, Write modes, item 4); otherwise the entry runs untrimmed.
    const model::AutomationLane* lane = document.laneFor(target.ref, target.param);
    const bool trimmed = trim && lane != nullptr && lane->read && !lane->points.empty() &&
                         (!gainLike(target) || start > static_cast<double>(INT32_MIN));
    detail::PassBinding binding;
    binding.passId = nextPassId_++;
    binding.target = target;
    binding.mode = mode;
    binding.trim = trimmed;
    binding.startValue = start;
    binding.actor = actor;
    if (trimmed) {
        binding.reference = *lane;
        lanesDirty_ = true;  // the reference may be newer than the lanes sent
    }
    // The override first, then the entry: the dispatcher sends the entry after
    // the values of its entity, so the first capture already hears the pass.
    dispatcher_.holdValue(overrideKey(target),
                          trimmed ? graph::TrackFaderNode::kOverrideTrim : graph::TrackFaderNode::kOverrideAbsolute);
    if (trimmed) {
        dispatcher_.holdValue(valueKey(target), 0.0);  // no difference yet
    }
    const auto moved = gestureValues_.find(valueKey(target));
    if (moved != gestureValues_.end() && dispatcher_.gestureOpen(valueKey(target))) {
        dispatcher_.updateGesture(valueKey(target), detail::channelValue(binding, moved->second), 0);
    }
    dispatcher_.openPass(binding.passId, valueKey(target));
    bindings_.emplace(binding.passId, std::move(binding));
}

void PlaybackEngine::closeBinding(const LaneTargetRef& target) {
    if (detail::PassBinding* binding = bindingFor(target)) {
        binding->gone = !dispatcher_.closePass(binding->passId);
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
        waiting_.erase(it->first);
        it = armed_.erase(it);
    }
}

model::Document PlaybackEngine::withReferences(const model::Document& document,
                                               const std::set<std::uint32_t>& releasing) const {
    model::Document heard = document;
    for (const auto& [passId, binding] : bindings_) {
        if (!binding.reference || releasing.count(passId) != 0 || !targetExists(document, binding.target)) {
            continue;
        }
        if (const model::AutomationLane* lane = heard.laneFor(binding.target.ref, binding.target.param)) {
            if (*lane == *binding.reference) {
                continue;
            }
            heard = heard.withoutAutomationLane(std::string(lane->id));
        }
        model::AutomationLane reference = *binding.reference;
        while (heard.automationLane(reference.id) != nullptr) {
            reference.id += "_ref";  // its id now names a lane on another target; only the curve matters here
        }
        heard = heard.withAutomationLane(std::move(reference));
    }
    return heard;
}

std::set<std::uint32_t> PlaybackEngine::goneBindings() const {
    std::set<std::uint32_t> out;
    for (const auto& [passId, binding] : bindings_) {
        if (binding.gone) {
            out.insert(passId);
        }
    }
    return out;
}

void PlaybackEngine::publishLanes() {
    if (bounce_ || !latest_ || !sent_ || prepared_ || pendingDoc_ || driver_.transitionInFlight() || driver_.laneSwapInFlight()) {
        return;  // the next graph, or the next table, carries it
    }
    const std::set<std::uint32_t> releasing = goneBindings();
    if (!lanesDirty_ && releasing.empty()) {
        return;
    }
    model::Document heard = withReferences(*latest_, releasing);
    std::set<std::string> refs;
    for (const model::DiffEntry& entry : model::diff(*sent_, heard)) {
        if (entry.entity.type != model::EntityType::automation_lane) {
            continue;
        }
        for (const model::Document* document : std::initializer_list<const model::Document*>{&*sent_, &heard}) {
            if (const model::AutomationLane* lane = document->automationLane(entry.entity.id)) {
                refs.insert(lane->target.ref);
            }
        }
    }
    auto table = std::make_unique<realtime::LaneTable>();
    table->epoch = driver_.liveEpoch();
    if (!refs.empty()) {
        const std::map<std::string, engine::TargetCurves> automation = engine::flattenAutomation(heard);
        for (const std::string& ref : refs) {
            const auto slot = slots_.find(ref);
            if (slot == slots_.end() || ref.rfind("plugin_slot:", 0) == 0) {
                pendingDoc_ = *latest_;  // no node of the live graph takes it: compile
                return;
            }
            table->entries.emplace_back(slot->second, engine::faderLanes(automation, ref));
        }
    }
    release(releasing, table.get());
    if ((!table->entries.empty() || !table->params.empty()) && !driver_.swapLanes(std::move(table))) {
        pendingDoc_ = *latest_;
    }
    sent_ = std::move(heard);
    lanesDirty_ = false;
    openWaiting();
}

void PlaybackEngine::release(const std::set<std::uint32_t>& releasing, realtime::LaneTable* table) {
    for (const std::uint32_t passId : releasing) {
        const auto found = bindings_.find(passId);
        if (found == bindings_.end()) {
            continue;
        }
        const LaneTargetRef target = found->second.target;
        bindings_.erase(found);
        if (hasBinding(target)) {
            continue;  // a newer entry on the target holds the override
        }
        const realtime::ParamKey key = valueKey(target);
        dispatcher_.releaseValue(overrideKey(target));
        dispatcher_.releaseValue(key);
        const auto moved = gestureValues_.find(key);
        const bool gesture = moved != gestureValues_.end() && dispatcher_.gestureOpen(key);
        const std::optional<double> value =
            gesture ? std::optional(moved->second) : (latest_ ? staticValue(*latest_, target) : std::nullopt);
        const auto slot = slots_.find(target.ref);
        if (table != nullptr && value && slot != slots_.end()) {
            table->params.push_back({slot->second, key.paramId, *value});
            table->params.push_back({slot->second, overrideParam(target), graph::TrackFaderNode::kOverrideOff});
        }
        if (gesture && waiting_.count(target) == 0) {
            dispatcher_.updateGesture(key, moved->second, 0);  // the gesture goes on without a pass
        }
    }
}

std::vector<PassEnded> PlaybackEngine::finishPasses() {
    if (loaded_) {
        dispatcher_.tick();  // what the gestures sent last is in the passes' final values
    }
    stop();
    (void)takeAutomation();
    return takeEndedPasses();
}

std::optional<model::Document> PlaybackEngine::takeAutomation() {
    std::optional<model::Document> committed;
    realtime::AutomationRecord record;
    while (driver_.popAutomation(record)) {
        const auto found = bindings_.find(record.passId);
        if (found == bindings_.end()) {
            continue;
        }
        detail::PassBinding& binding = found->second;
        if (record.pass > binding.lastPass) {
            binding.gone = binding.gone || (record.end && record.reason == realtime::PassEnd::closed);
            continue;
        }
        if (!record.end) {
            if (!binding.running || record.pass != binding.pass) {
                binding.pass = record.pass;
                binding.points.clear();
                binding.captured = 0;
                binding.running = true;
            }
            // Equal positions collapse: captured positions strictly increase.
            if (!binding.points.empty() && record.sample <= binding.points.back().sample) {
                binding.points.back().value = record.value;
                binding.points.back().dropped += record.dropped;
            } else {
                binding.points.push_back({record.sample, record.value, record.dropped});
            }
            ++binding.captured;
            continue;
        }
        if (record.pass != 0 && record.pass == binding.pass && binding.running) {
            if (std::optional<model::Document> document = commitPass(binding, record.sample, record.dropped)) {
                committed = std::move(document);
            }
        }
        binding.running = false;
        binding.points.clear();
        if (record.reason == realtime::PassEnd::closed) {
            binding.gone = true;
        } else if (record.reason == realtime::PassEnd::stopped && binding.mode == PassMode::latch && !binding.closed &&
                   !dispatcher_.gestureOpen(valueKey(binding.target))) {
            closeBinding(binding.target);  // Latch holds its value until transport stop
            binding.lastPass = record.pass;
        }
    }
    return committed;
}

std::optional<model::Document> PlaybackEngine::commitPass(detail::PassBinding& binding, std::int64_t lastFrame,
                                                          std::uint64_t dropped) {
    if (binding.points.empty()) {
        return std::nullopt;  // no block was processed: nothing to commit
    }
    const LaneTargetRef& target = binding.target;
    const bool gain = gainLike(target);
    // Where the pass commits (main while a preview is heard): its lane and its
    // target are that document's; the Trim reference came from the values heard.
    const model::Document& document = gestureDocument();
    const model::AutomationTarget lane = modelTarget(target);
    PassEnded ended;
    ended.target = target;
    ended.mode = binding.mode;
    ended.trim = binding.trim;
    ended.captured = binding.captured;
    ended.thinned = dropped;
    ended.laneId = command::passLaneId(document, lane);
    if (!targetExists(document, target)) {
        // Removed while the pass ran (spec, Write modes, item 8): not converted.
        ended.error = "not_found";
        ended.errorMessage = "no " + target.ref + ": it was removed while the pass ran";
        ended_.push_back(std::move(ended));
        return std::nullopt;
    }
    std::vector<command::CapturedPoint> captured;
    captured.reserve(binding.points.size());
    for (const detail::PassBinding::Value& point : binding.points) {
        captured.push_back(command::CapturedPoint{point.sample, pointValue(point.value, gain), point.dropped});
    }
    // Under Trim the hold points and the thinning work on the differences.
    std::vector<model::AutomationPoint> held;
    for (const command::CapturedPoint& point : command::holdPass(captured, document.root().sampleRate / 10)) {
        held.push_back(model::AutomationPoint{point.position, point.value});
    }
    const std::vector<model::AutomationPoint> kept = command::thinPass(held, target.param);
    // Hold points count in neither number: a captured point that is not kept was thinned.
    ended.thinned += static_cast<std::uint64_t>(
        std::count_if(captured.begin(), captured.end(), [&kept](const command::CapturedPoint& point) {
            return !std::binary_search(
                kept.begin(), kept.end(), model::AutomationPoint{point.position, 0},
                [](const model::AutomationPoint& a, const model::AutomationPoint& b) { return a.position < b.position; });
        }));
    std::vector<model::AutomationPoint> points = kept;
    const std::int64_t start = kept.front().position;
    const std::int64_t end = std::max(lastFrame, kept.back().position);
    if (binding.reference) {
        // Trim converts to absolute values against the entry's reference, at each
        // kept capture and each reference point inside the range (item 8).
        const std::vector<model::AutomationPoint>& reference = binding.reference->points;
        std::set<std::int64_t> positions;
        for (const model::AutomationPoint& point : kept) {
            positions.insert(point.position);
        }
        for (const model::AutomationPoint& point : reference) {
            if (point.position >= start && point.position <= end) {
                positions.insert(point.position);
            }
        }
        points.clear();
        for (const std::int64_t position : positions) {
            const std::int32_t old = command::curveValueAt(reference, target.param, position);
            const std::int32_t difference = differenceAt(kept, position);
            std::int32_t value = INT32_MIN;
            if (!gain || (old != INT32_MIN && difference != INT32_MIN)) {
                value = pointValue(static_cast<double>(old) + static_cast<double>(difference), gain);
            }
            points.push_back(model::AutomationPoint{position, value});
        }
    }
    std::optional<model::Document> committed;
    try {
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
        committed = revision.document;
    } catch (const command::CommandError& error) {
        ended.error = error.code();
        ended.errorMessage = error.what();
    } catch (const std::exception& error) {
        // The journal could not be written, say: the pass is lost, and reported.
        ended.error = "internal_error";
        ended.errorMessage = error.what();
    }
    ended_.push_back(std::move(ended));
    return committed;
}

std::string PlaybackEngine::passTime() const {
    return options_.clock ? options_.clock() : std::string("1970-01-01T00:00:00Z");
}

}  // namespace siann::playback
