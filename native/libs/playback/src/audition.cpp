#include "siann/playback/audition.hpp"

#include <algorithm>
#include <numeric>
#include <utility>

#include "siann/command/command.hpp"
#include "siann/command/take.hpp"

namespace siann::playback {

AuditionError::AuditionError(std::string code, const std::string& message, std::optional<AuditionBudgetDetail> detail)
    : std::runtime_error(message), code_(std::move(code)), detail_(std::move(detail)) {}

Auditioner::Auditioner(PlaybackEngine& engine, session::Session& session) : engine_(engine), session_(session) {}

Auditioner::~Auditioner() {
    engine_.setGestureBranch(std::nullopt);
    engine_.setGestureHearsPreview(false);
}

const model::Document& Auditioner::proposalDocument(const command::BranchId& branchId) const {
    if (!session_.history().isOpen(branchId)) {
        throw AuditionError("audition_not_found", "no open proposal branch " + branchId);
    }
    return session_.history().branchHead(branchId).document;
}

void Auditioner::requireWithinBudget(const model::Document& document, const std::string& what) const {
    const AuditionCost cost = engine_.estimateCost(document);
    const AuditionBudget& budget = engine_.options().auditionBudget;
    if (cost.bytes > budget.maxBytes) {
        throw AuditionError("audition_budget_exceeded",
                            "auditioning " + what + " needs " + std::to_string(cost.bytes) + " bytes for " +
                                std::to_string(cost.newStreams) + " new streams, over the memory budget of " +
                                std::to_string(budget.maxBytes) + " bytes",
                            AuditionBudgetDetail{"memory", cost.bytes, budget.maxBytes});
    }
    if (cost.nodes > budget.maxNodes) {
        throw AuditionError("audition_budget_exceeded", "auditioning " + what + " needs " +
                                                            std::to_string(cost.nodes) +
                                                            " nodes, over the CPU budget of " +
                                                            std::to_string(budget.maxNodes) + " nodes",
                            AuditionBudgetDetail{"cpu", cost.nodes, budget.maxNodes});
    }
}

void Auditioner::audition(const command::BranchId& branchId) {
    const model::Document& document = proposalDocument(branchId);
    requireWithinBudget(document, branchId);
    engine_.update(document);
    heard_ = branchId;
    preview_.reset();
    take_.reset();
    engine_.setGestureBranch(branchId);
    engine_.setGestureHearsPreview(false);
}

void Auditioner::preview(const std::string& planHash, std::optional<std::vector<std::size_t>> ticked) {
    std::vector<std::size_t> steps;
    if (ticked) {
        steps = std::move(*ticked);
    } else {
        const command::Plan* plan = session_.plans().find(planHash);
        if (plan == nullptr) {
            throw command::CommandError("not_found", "no plan with hash " + planHash);
        }
        steps.resize(plan->steps.size());
        std::iota(steps.begin(), steps.end(), std::size_t{0});
    }
    const model::Document document = session_.previewPlan(planHash, steps);
    requireWithinBudget(document, "plan " + planHash);
    engine_.update(document);
    std::sort(steps.begin(), steps.end());
    heard_.reset();
    preview_ = AuditionPreview{planHash, std::move(steps)};
    take_.reset();
    engine_.setGestureBranch(std::nullopt);
    engine_.setGestureHearsPreview(true);  // gestures return to the preview's values
}

void Auditioner::take(const std::string& trackId, std::uint8_t lane) {
    const model::Document document = command::takeDocument(session_.history().head().document, trackId, lane);
    requireWithinBudget(document, "take " + std::to_string(lane + 1) + " of track " + trackId);
    engine_.update(document);
    heard_.reset();
    preview_.reset();
    take_ = AuditionTake{trackId, lane};
    // Gestures commit onto main, which ends the audition; a take changes no
    // value a gesture moves, so they start from and return to main's.
    engine_.setGestureBranch(std::nullopt);
    engine_.setGestureHearsPreview(false);
}

void Auditioner::onPlansChanged() {
    if (!preview_) {
        return;
    }
    const command::Plan* plan = session_.plans().find(preview_->plan);
    if (plan == nullptr || plan->state != command::PlanState::validated) {
        hear(Side::main);
    }
}

void Auditioner::hear(Side) {
    engine_.update(session_.history().head().document);
    heard_.reset();
    preview_.reset();
    take_.reset();
    engine_.setGestureBranch(std::nullopt);
    engine_.setGestureHearsPreview(false);
}

void Auditioner::onMainCommitted() {
    if (take_) {
        // The take was derived from a head that is no longer main's, and an
        // edit ends the listening: main's new head is heard.
        hear(Side::main);
        return;
    }
    if (preview_) {
        // The preview follows main's head; a stale plan, steps that no longer
        // apply or a switch over the budget end it.
        try {
            const model::Document document = session_.previewPlan(preview_->plan, preview_->steps);
            requireWithinBudget(document, "plan " + preview_->plan);
            engine_.update(document);
            return;
        } catch (const command::CommandError&) {
        } catch (const AuditionError&) {
        }
        hear(Side::main);
        return;
    }
    if (!heard_) {
        engine_.update(session_.history().head().document);
    }
}

void Auditioner::onBranchCommitted(const command::BranchId& branchId) {
    if (heard_ == branchId) {
        engine_.update(proposalDocument(branchId));
    }
}

const command::Revision& Auditioner::merge(const command::BranchId& branchId, std::string actor, std::string time) {
    (void)proposalDocument(branchId);  // audition_not_found
    const command::Revision& merged = session_.merge(branchId, std::move(actor), std::move(time));
    if (heard_ == branchId) {
        hear(Side::main);
    } else {
        onMainCommitted();  // main moved: follow it when main is heard
    }
    return merged;
}

void Auditioner::discard(const command::BranchId& branchId) {
    (void)proposalDocument(branchId);  // audition_not_found
    session_.discard(branchId);
    if (heard_ == branchId) {
        hear(Side::main);
    }
}

}  // namespace siann::playback
