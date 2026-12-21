#pragma once

// Plans in the engine (architecture spec, "Plans" and "Canonical JSON and
// hashes"). A plan is a list of commands reviewed against one base revision.
// Its readSet and writeSet record entity hashes at that revision; the plan
// stays valid while every one of those entities is unchanged at the head
// (per entity, not per head revision). Approval and apply re-check that and
// throw PlanStaleError otherwise. Partial approval turns a proper subset of
// the steps into a sub-plan with its own hash and rejects the original.
//
// planHash = sha256(JCS(plan)) without the lifecycle fields and the metadata
// (title, intent, actor); it must match
// the Node bridge (src/hash/plan-hash.js) on fixtures/plan/plan-hash.json.
// Plans are in-memory engine state in M3; they are not stored in the bundle.

#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/command/history.hpp"
#include "siann/hash/json.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/model/document.hpp"

namespace siann::command {

inline constexpr std::string_view kPlanSchema = "siann.plan.v1";

enum class PlanState { draft, validated, approved, rejected, applied, rolled_back };

std::string_view planStateName(PlanState state) noexcept;

// One readSet or writeSet entry. entityHash is empty when the entity is absent
// at the base revision (the plan creates it).
struct EntitySnapshot {
    model::EntityRef ref;
    std::optional<hash::Digest> entityHash;

    friend bool operator==(const EntitySnapshot&, const EntitySnapshot&) = default;
};

// Who submitted a plan (m5b-engine-plan-metadata): the kind of the credential
// the request came with and the client's name, both set by the protocol server.
enum class PlanActorKind { mcp, ui };

std::string_view planActorKindName(PlanActorKind kind) noexcept;

struct PlanActor {
    PlanActorKind kind = PlanActorKind::ui;
    std::string name;

    friend bool operator==(const PlanActor&, const PlanActor&) = default;
};

// A plan's metadata, fixed at submission and not part of planHash (spec,
// "Plans", decisions of 2026-11-15).
struct PlanMetadata {
    std::optional<std::string> title;
    std::optional<std::string> intent;
    std::optional<PlanActor> actor;
};

// The submission limits: a title is 1 to kPlanTitleMaxBytes UTF-8 bytes on one
// line without a control character (U+0000 to U+001F, U+007F to U+009F); an
// intent is 1 to kPlanIntentMaxBytes bytes without a control character other
// than tab, LF and CR. Neither may carry a display-unsafe character (bidi
// formatting, U+2028, U+2029: display_text.hpp), and both must be well-formed
// UTF-8, checked here rather than trusted to the JSON parser. Throws
// CommandError invalid_plan_metadata.
inline constexpr std::size_t kPlanTitleMaxBytes = 200;
inline constexpr std::size_t kPlanIntentMaxBytes = 2000;
void checkPlanMetadata(const PlanMetadata& metadata);

struct Plan {
    std::string baseRevision;
    std::vector<Command> steps;
    std::vector<EntitySnapshot> readSet;   // sorted by (type name, id), unique
    std::vector<EntitySnapshot> writeSet;  // sorted by (type name, id), unique
    std::optional<std::string> parentPlan;  // "sha256:..." of the plan a sub-plan came from

    // Lifecycle fields; not part of planHash.
    std::optional<std::string> hashText;  // JSON "hash"
    PlanState state = PlanState::draft;
    std::optional<std::string> approvedBy;
    std::optional<std::string> approvedAt;
    std::optional<std::string> rejectedBy;
    std::optional<std::string> rejectedAt;
    std::optional<std::string> rejectionNote;
    std::optional<std::string> appliedRevision;

    // Metadata (m5b-engine-plan-metadata); not part of planHash either.
    std::optional<std::string> title;
    std::optional<std::string> intent;
    std::optional<PlanActor> actor;

    // Parses a siann.plan.v1 object. Unknown fields are rejected. Throws
    // CommandError invalid_plan or invalid_entity_set.
    static Plan fromJson(const json::Value& value);
    // Parses JSON text; text that cannot be canonicalized (numbers out of
    // range, lone surrogates, invalid UTF-8, duplicate keys) is
    // plan_not_canonicalizable.
    static Plan parse(std::string_view text);
    json::Value toJson() const;
};

// The fields planHash leaves out, as JSON keys.
const std::vector<std::string_view>& planHashExcludedFields();

hash::Digest planHash(const Plan& plan);

struct StaleEntity {
    model::EntityRef entity;
    model::DiffEntry::Change change = model::DiffEntry::Change::modified;

    friend bool operator==(const StaleEntity&, const StaleEntity&) = default;
};


// Code plan_stale. plan() is the hash of the stale plan (for partial approval,
// the sub-plan).
class PlanStaleError : public CommandError {
public:
    PlanStaleError(std::string planHashText, std::vector<StaleEntity> changed);

    const std::string& plan() const noexcept { return plan_; }
    const std::vector<StaleEntity>& changedEntities() const noexcept { return changed_; }
    std::vector<std::string> changedEntityKeys() const;

private:
    std::string plan_;
    std::vector<StaleEntity> changed_;
};

// Code audition_step_dependency (m5c-engine-audition-ticked): a ticked step of a
// plan preview does not apply without the unticked ones. step() is the step's
// index in the original plan, cause() the code of the command error it threw.
class StepDependencyError : public CommandError {
public:
    StepDependencyError(std::size_t step, std::string cause, const std::string& message);

    const std::string& cause() const noexcept { return cause_; }

private:
    std::string cause_;
};

// Holds plans by hash text. Errors are CommandError: not_found (unknown plan
// or base revision), invalid_state, invalid_params, plan_stale
// (PlanStaleError), plan_not_applied, rollback_conflict (RollbackError), or
// the error of a failing step.
class PlanStore {
public:
    // Commits the steps as one plan revision and returns it.
    using Commit = std::function<const Revision&(std::vector<Command> steps, std::string actor, std::string time)>;
    // Rolls back the plan revision with the given id and returns the new revision.
    using Rollback =
        std::function<const Revision&(const std::string& planRevisionId, std::string actor, std::string time)>;

    // Prepares the steps at baseRevision, computes writeSet from their
    // declared effects and resolves readSet hashes there. The plan is stored
    // as validated with the metadata (checkPlanMetadata first: nothing is
    // stored when it throws). Submitting an identical plan returns the stored
    // one unchanged, whatever metadata the resubmission carries.
    const Plan& submit(const History& history, std::vector<Command> steps, std::vector<model::EntityRef> readSet,
                       const std::string& baseRevision, PlanMetadata metadata = {});

    // Entities of the read and write sets whose head hash differs from the
    // recorded one; empty means the plan is not stale.
    std::vector<StaleEntity> validate(const History& history, std::string_view planHashText) const;

    const Plan& approve(const History& history, std::string_view planHashText, std::string approvedBy,
                        std::string time);

    // See the spec for the order: the sub-plan is prepared at the base
    // revision first (invalid_params with the step index within the sub-plan,
    // nothing changes), then stored as validated with the original's title,
    // intent and actor, the original is rejected, and the sub-plan is approved
    // (PlanStaleError leaves it validated).
    const Plan& approvePartial(const History& history, std::string_view planHashText,
                               const std::vector<std::size_t>& stepIndexes, std::string approvedBy,
                               std::string time);

    const Plan& reject(std::string_view planHashText, std::string rejectedBy, std::string time, std::string note);

    // What hearing these steps of a validated plan plays (m5c-engine-audition-ticked;
    // spec, "Proposal audition (A/B)", decisions of 2026-12-21): the steps, in
    // the plan's order whatever the order given, prepared on main's head after
    // the plan's staleness check. Changes nothing: no plan, state or generation.
    // Throws not_found, invalid_state (not validated), invalid_params (no step,
    // a step twice, an index out of range), PlanStaleError, or
    // StepDependencyError for the first ticked step that does not apply.
    model::Document previewDocument(const History& history, std::string_view planHashText,
                                    const std::vector<std::size_t>& stepIndexes) const;

    // Re-runs the staleness check, then commits through history.commit (or the
    // given commit function, which the session uses for its journal).
    const Revision& apply(History& history, std::string_view planHashText, std::string actor, std::string time);
    const Revision& apply(const History& history, std::string_view planHashText, std::string actor,
                          std::string time, const Commit& commit);

    // Rolls back an applied plan through history.rollback (or the given
    // function, which the session uses for its journal) and marks it
    // rolled_back. A plan in any other state is plan_not_applied; on
    // rollback_conflict the plan stays applied.
    const Revision& rollback(History& history, std::string_view planHashText, std::string actor, std::string time);
    const Revision& rollback(std::string_view planHashText, std::string actor, std::string time,
                             const Rollback& rollbackRevision);

    // A plan rolled back by its revision instead of its hash (siann-protocol
    // item 14, plan.rollback {revision}): every applied plan whose
    // appliedRevision is revisionId becomes rolled_back. No-op when none is.
    void markRolledBack(std::string_view revisionId);

    const Plan* find(std::string_view planHashText) const noexcept;
    std::size_t size() const noexcept { return plans_.size(); }
    // Every plan in the order it was first stored (submission order; a
    // partial approval's sub-plan after the plans before it), for plan.list.
    std::vector<const Plan*> list() const;

    // Proposed plans (spec, "Revision DAG — single history", proposed plans):
    // an approved plan linked to the open branch it was proposed onto. While
    // linked, apply, reject and propose are invalid_state; the plan stays
    // approved until the branch is merged (landProposal: applied at the merge
    // revision) or discarded (withdrawProposal: the link goes).
    //
    // propose checks the plan (not_found, invalid_state), then calls open,
    // which opens the branch and commits the steps and returns its id, then
    // links them. If open throws, nothing is linked.
    using Propose = std::function<BranchId(const Plan& plan)>;
    BranchId propose(std::string_view planHashText, const Propose& open);
    std::optional<BranchId> proposalBranch(std::string_view planHashText) const;
    std::optional<std::string> proposedPlan(const BranchId& branchId) const;
    // What a merge of the branch guards besides its write set: the proposed
    // plan's read and write sets (nothing for a branch without a plan).
    std::vector<model::EntityRef> guardedEntities(const BranchId& branchId) const;
    // Both are no-ops for a branch without a plan.
    void landProposal(const BranchId& branchId, const std::string& revisionId);
    void withdrawProposal(const BranchId& branchId);

    // Changes whenever a plan is stored or a plan's state or proposal link
    // changes, and only then (protocol server: plan.changed is looked for only
    // after a request that moved it). Values are unique across stores, so a
    // new store never shows an older store's value; a copy keeps its source's.
    std::uint64_t generation() const noexcept { return generation_; }

private:
    static std::uint64_t nextGeneration() noexcept;
    void touch() noexcept { generation_ = nextGeneration(); }

    Plan& require(std::string_view planHashText);
    const Plan& store(Plan plan);
    void requireFresh(const History& history, const Plan& plan) const;
    void requireNotProposed(std::string_view planHashText) const;

    std::map<std::string, Plan, std::less<>> plans_;
    std::vector<std::string> order_;  // hash texts in the order they were first stored
    std::map<BranchId, std::string> proposals_;  // open branch -> plan hash text
    std::uint64_t generation_ = nextGeneration();
};

}  // namespace siann::command
