#pragma once

#include <optional>
#include <stdexcept>
#include <string>

#include "siann/protocol/audition_port.hpp"

namespace siann::test {

// An audition port that fails to follow a commit: what comes after a revision is
// journaled must not undo what the job says of it.
class FailingAuditionPort final : public protocol::AuditionPort {
public:
    void audition(const command::BranchId&) override {}
    void hearMain() override {}
    std::optional<command::BranchId> heard() const override { return std::nullopt; }
    const command::Revision& merge(const command::BranchId&, std::string, std::string) override {
        throw protocol::AuditionPortError("audition_not_found", "nothing to merge");
    }
    void discard(const command::BranchId&) override {}
    void mainCommitted() override {
        ++calls;
        throw std::runtime_error("the graph could not be built");
    }
    int calls = 0;
};

}  // namespace siann::test
