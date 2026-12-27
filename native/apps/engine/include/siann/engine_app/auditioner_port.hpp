#pragma once

// The engine host's AuditionPort: a real playback::Auditioner behind the
// protocol's interface, its AuditionError translated into AuditionPortError
// with the budget as data. rebind() points it at another auditioner
// (session.open), or at none while the engine host has no graph: then
// heard() is main, the commit notices do nothing, merge() and discard() go
// straight to the session given to unbind() (nothing is heard, so no sound has
// to follow; without a session they throw too) and the rest throws
// AuditionPortError audition_unavailable. Header-only: the protocol tests put it
// over their own engine.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "siann/playback/audition.hpp"
#include "siann/protocol/audition_port.hpp"
#include "siann/session/session.hpp"

namespace siann::engine_app {

class AuditionerPort final : public protocol::AuditionPort {
public:
    AuditionerPort() = default;
    explicit AuditionerPort(playback::Auditioner& auditioner) : auditioner_(&auditioner) {}

    void rebind(playback::Auditioner& auditioner) { auditioner_ = &auditioner; }
    // No graph: merge and discard reach `session` directly.
    void unbind(session::Session& session) {
        auditioner_ = nullptr;
        session_ = &session;
    }

    void audition(const command::BranchId& branchId) override {
        translated([&] { bound().audition(branchId); });
    }
    void hearMain() override { bound().hear(playback::Auditioner::Side::main); }
    std::optional<command::BranchId> heard() const override {
        return auditioner_ != nullptr ? auditioner_->heard() : std::nullopt;
    }
    const command::Revision& merge(const command::BranchId& branchId, std::string actor, std::string time) override {
        if (auditioner_ == nullptr && session_ != nullptr) {
            return session_->merge(branchId, std::move(actor), std::move(time));
        }
        const command::Revision* merged = nullptr;
        translated([&] { merged = &bound().merge(branchId, std::move(actor), std::move(time)); });
        return *merged;
    }
    void discard(const command::BranchId& branchId) override {
        if (auditioner_ == nullptr && session_ != nullptr) {
            session_->discard(branchId);
            return;
        }
        translated([&] { bound().discard(branchId); });
    }
    void mainCommitted() override {
        if (auditioner_ != nullptr) {
            auditioner_->onMainCommitted();
        }
    }
    void preview(const std::string& planHash, std::optional<std::vector<std::size_t>> steps) override {
        translated([&] { bound().preview(planHash, std::move(steps)); });
    }
    std::optional<protocol::AuditionPreviewData> previewed() const override {
        if (auditioner_ == nullptr || !auditioner_->previewed()) {
            return std::nullopt;
        }
        const playback::AuditionPreview& shown = *auditioner_->previewed();
        return protocol::AuditionPreviewData{shown.plan, shown.steps};
    }
    void plansChanged() override {
        if (auditioner_ != nullptr) {
            auditioner_->onPlansChanged();
        }
    }
    void take(const std::string& trackId, std::uint8_t lane) override {
        translated([&] { bound().take(trackId, lane); });
    }
    std::optional<protocol::AuditionTakeData> taken() const override {
        if (auditioner_ == nullptr || !auditioner_->taken()) {
            return std::nullopt;
        }
        const playback::AuditionTake& shown = *auditioner_->taken();
        return protocol::AuditionTakeData{shown.trackId, shown.lane};
    }
    void branchCommitted(const command::BranchId& branchId) override {
        if (auditioner_ != nullptr) {
            auditioner_->onBranchCommitted(branchId);
        }
    }

private:
    playback::Auditioner& bound() const {
        if (auditioner_ == nullptr) {
            throw protocol::AuditionPortError("audition_unavailable",
                                              "the session's graph could not be built, so nothing can be auditioned");
        }
        return *auditioner_;
    }

    template <class Fn>
    static void translated(Fn&& fn) {
        try {
            fn();
        } catch (const playback::AuditionError& error) {
            std::optional<protocol::AuditionBudgetData> budget;
            if (const auto& detail = error.detail()) {
                budget = protocol::AuditionBudgetData{detail->resource, detail->needed, detail->budget};
            }
            throw protocol::AuditionPortError(error.code(), error.what(), std::move(budget));
        }
    }

    playback::Auditioner* auditioner_ = nullptr;
    session::Session* session_ = nullptr;
};

}  // namespace siann::engine_app
