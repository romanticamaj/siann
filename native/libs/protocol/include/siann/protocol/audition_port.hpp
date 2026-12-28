#pragma once

// The protocol server's way to the auditioner (architecture spec,
// "siann-protocol", AuditionPort). siann-protocol does not link the playback
// engine; the engine host implements this interface over
// playback::Auditioner and hands it to the server in ServerOptions. Every
// call runs on the command thread.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "siann/command/history.hpp"

namespace siann::protocol {

// What an audition_budget_exceeded refusal needed against the budget.
struct AuditionBudgetData {
    std::string resource;  // "memory" (bytes) or "cpu" (graph nodes)
    std::uint64_t needed = 0;
    std::uint64_t budget = 0;
};

// A plan preview heard (m5c-engine-audition-ticked): the plan's hash and the
// ticked step indexes, sorted.
struct AuditionPreviewData {
    std::string plan;
    std::vector<std::size_t> steps;

    friend bool operator==(const AuditionPreviewData&, const AuditionPreviewData&) = default;
};

// A take heard (take audition, Protocol v0 item 47): the track and the lane.
struct AuditionTakeData {
    std::string trackId;
    std::uint8_t lane = 0;

    friend bool operator==(const AuditionTakeData&, const AuditionTakeData&) = default;
};

// Thrown by a port. Codes: audition_budget_exceeded (with budget()),
// audition_not_found, audition_unavailable.
class AuditionPortError : public std::runtime_error {
public:
    AuditionPortError(std::string code, const std::string& message, std::optional<AuditionBudgetData> budget = {})
        : std::runtime_error(message), code_(std::move(code)), budget_(std::move(budget)) {}

    const std::string& code() const noexcept { return code_; }
    const std::optional<AuditionBudgetData>& budget() const noexcept { return budget_; }

private:
    std::string code_;
    std::optional<AuditionBudgetData> budget_;
};

class AuditionPort {
public:
    virtual ~AuditionPort() = default;

    // Hears an open proposal branch. Throws AuditionPortError; a refusal
    // changes nothing.
    virtual void audition(const command::BranchId& branchId) = 0;
    // Hears main's head again.
    virtual void hearMain() = 0;
    // The proposal heard, or nothing when main is heard.
    virtual std::optional<command::BranchId> heard() const = 0;
    // Merges or discards a branch so the sound follows. Throw
    // AuditionPortError audition_not_found, or the session's CommandError.
    virtual const command::Revision& merge(const command::BranchId& branchId, std::string actor,
                                           std::string time) = 0;
    virtual void discard(const command::BranchId& branchId) = 0;
    // A revision the server committed on main or on a branch.
    virtual void mainCommitted() {}
    virtual void branchCommitted(const command::BranchId& branchId) { (void)branchId; }

    // m5c-engine-audition-ticked (spec, "Proposal audition (A/B)", decisions of
    // 2026-12-21). Hears the ticked steps of a validated plan on main's head
    // (every step when `steps` is empty), replacing the side heard. Throws the
    // plan store's command::CommandError (not_found, invalid_state,
    // invalid_params, plan_stale, audition_step_dependency) or
    // AuditionPortError; a refusal changes nothing. A port without an
    // auditioner answers audition_unavailable.
    virtual void preview(const std::string& planHash, std::optional<std::vector<std::size_t>> steps) {
        (void)planHash;
        (void)steps;
        throw AuditionPortError("audition_unavailable", "this port cannot preview a plan");
    }
    // The preview heard, or nothing (heard() is then main or a branch).
    virtual std::optional<AuditionPreviewData> previewed() const { return std::nullopt; }
    // A plan's state changed: a preview of a plan no longer validated ends.
    virtual void plansChanged() {}

    // Take audition (spec, "Proposal audition (A/B)", decided 2026-12-27;
    // Protocol v0 item 47). Hears the take on `lane` of `trackId` in place of
    // the track's chosen one, on main's head, replacing the side heard; nothing
    // is committed. Throws command::CommandError not_found or
    // AuditionPortError; a refusal changes nothing. A port without an
    // auditioner answers audition_unavailable.
    virtual void take(const std::string& trackId, std::uint8_t lane) {
        (void)trackId;
        (void)lane;
        throw AuditionPortError("audition_unavailable", "this port cannot hear a take");
    }
    // The take heard, or nothing (heard() is then main or a branch).
    virtual std::optional<AuditionTakeData> taken() const { return std::nullopt; }
};

}  // namespace siann::protocol
