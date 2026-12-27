#pragma once

// Proposal audition (architecture spec, "Proposal audition (A/B)", decisions
// of 2026-11-05). One side is heard: main or one open proposal branch. Hearing
// a side hands its document to the playback engine, so a switch is an
// ordinary structural transition (duck-and-swap) and only the live graph
// exists; the side not heard keeps only its document. Before a proposal is
// heard, the cost of the switch is estimated against the engine's audition
// budget and the switch is refused with a reason when it is over.
//
// The heard side follows its own commits only: call onMainCommitted() after a
// main commit and onBranchCommitted() after a branch commit. Fader gestures
// that end while a proposal is heard commit onto its branch.
//
// A third side (m5c-engine-audition-ticked; decisions of 2026-12-21): a
// preview of a validated plan's ticked steps, applied on main's head
// (Session::previewPlan). It has no branch and no revision; it follows main's
// commits and ends when the plan is stale, the steps no longer apply, or the
// plan leaves validated (onPlansChanged()). Gestures commit onto main; they
// start from and, on a cancel or a refused commit, return to the preview's
// values (PlaybackEngine::setGestureHearsPreview).
//
// A fourth side (take audition; decided 2026-12-27): one take of one track in
// place of the chosen one, main's head with that take's clips unmuted and the
// overlapping clips of the track's other lanes muted (command::takeDocument).
// It has no branch, no revision and no plan. It does not follow main: any main
// commit ends it and main is heard. Gestures commit onto main.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

#include "siann/command/history.hpp"
#include "siann/playback/playback_engine.hpp"
#include "siann/session/session.hpp"

namespace siann::playback {

// What a budget refusal needed against which budget.
struct AuditionBudgetDetail {
    std::string resource;  // "memory" (bytes) or "cpu" (graph nodes)
    std::size_t needed = 0;
    std::size_t budget = 0;
};

class AuditionError : public std::runtime_error {
public:
    AuditionError(std::string code, const std::string& message, std::optional<AuditionBudgetDetail> detail = {});

    // Stable codes: audition_budget_exceeded (the reason names what the switch
    // needs against the budget, and detail() gives it as data),
    // audition_not_found (no open proposal).
    const std::string& code() const noexcept { return code_; }
    const std::optional<AuditionBudgetDetail>& detail() const noexcept { return detail_; }

private:
    std::string code_;
    std::optional<AuditionBudgetDetail> detail_;
};

// A plan preview heard: the plan's hash and the ticked step indexes, sorted.
struct AuditionPreview {
    std::string plan;
    std::vector<std::size_t> steps;

    friend bool operator==(const AuditionPreview&, const AuditionPreview&) = default;
};

// A take heard (take audition, decided 2026-12-27): the track and the lane.
struct AuditionTake {
    std::string trackId;
    std::uint8_t lane = 0;

    friend bool operator==(const AuditionTake&, const AuditionTake&) = default;
};

class Auditioner {
public:
    enum class Side { main };

    // The engine must be loaded and must outlive the auditioner.
    Auditioner(PlaybackEngine& engine, session::Session& session);
    ~Auditioner();
    Auditioner(const Auditioner&) = delete;
    Auditioner& operator=(const Auditioner&) = delete;

    // Hears an open proposal, replacing the side heard. Throws AuditionError;
    // a refusal changes nothing.
    void audition(const command::BranchId& branchId);
    // Hears main's head again. Never refused.
    void hear(Side side);
    // The proposal heard, or nothing when main, a preview or a take is heard.
    const std::optional<command::BranchId>& heard() const noexcept { return heard_; }

    // Hears the ticked steps of a validated plan on main's head (every step
    // when `ticked` is empty), replacing the side heard. Throws the plan
    // store's CommandError (not_found, invalid_state, invalid_params,
    // PlanStaleError, StepDependencyError) or AuditionError
    // audition_budget_exceeded; a refusal changes nothing.
    void preview(const std::string& planHash, std::optional<std::vector<std::size_t>> ticked);
    // The preview heard, or nothing.
    const std::optional<AuditionPreview>& previewed() const noexcept { return preview_; }
    // A plan's state changed: a preview whose plan is no longer validated ends.
    void onPlansChanged();

    // Hears the take on `lane` of `trackId` in place of the track's chosen one
    // (command::takeDocument of main's head), replacing the side heard. Nothing
    // is committed. Throws CommandError not_found (no such track, no take clip
    // on the lane) or AuditionError audition_budget_exceeded; a refusal changes
    // nothing. It ends, main heard, on hear(main) and on any main commit.
    void take(const std::string& trackId, std::uint8_t lane);
    // The take heard, or nothing.
    const std::optional<AuditionTake>& taken() const noexcept { return take_; }

    // A commit landed on main or on a branch: the engine follows it only when
    // that side is heard.
    void onMainCommitted();
    void onBranchCommitted(const command::BranchId& branchId);

    // Merges a proposal into main (session.merge); if it was heard, main is
    // heard at once and gestures commit onto main again; if main was heard,
    // the engine follows main's new head. Throws AuditionError
    // audition_not_found, or the merge's CommandError (branch_conflict, ...),
    // which changes nothing: the proposal stays heard.
    const command::Revision& merge(const command::BranchId& branchId, std::string actor, std::string time);
    // Discards a proposal (session.discard); if it was heard, main is heard.
    // Throws AuditionError audition_not_found.
    //
    // Close branches through these two: a heard branch closed on the session
    // directly leaves heard() naming it until hear(main), and a gesture that
    // ends meanwhile is audition_not_found.
    void discard(const command::BranchId& branchId);

private:
    const model::Document& proposalDocument(const command::BranchId& branchId) const;
    // Throws AuditionError audition_budget_exceeded when hearing `document` is over the budget.
    void requireWithinBudget(const model::Document& document, const std::string& what) const;

    PlaybackEngine& engine_;
    session::Session& session_;
    std::optional<command::BranchId> heard_;
    std::optional<AuditionPreview> preview_;
    std::optional<AuditionTake> take_;
};

}  // namespace siann::playback
