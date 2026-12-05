#pragma once

// The protocol server's way to the automation write passes of the playback
// engine (m6a-write-passes; architecture spec, "Automation", Write modes, items
// 2, 3 and 8, and Protocol v0 item 37; docs/schemas/protocol-automation-v0.md).
// siann-protocol does not link the playback engine; the engine host implements
// this interface over playback::PlaybackEngine and hands it to the server in
// ServerOptions, as it does GesturePort. Every call runs on the command thread.
//
// The server checks the shape of automation.arm (targets, the pairs the lanes
// take, the mode, trim) and publishes the events; the port owns the arm state,
// the passes and their commits.

#include <compare>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace siann::protocol {

// A lane target {ref, param}: gain and pan of track:<id> and bus:<id>, level of
// send:<id>, gain of master:master.
struct AutomationTarget {
    std::string ref;
    std::string param;
    friend auto operator<=>(const AutomationTarget&, const AutomationTarget&) = default;
};

enum class ArmMode { off, write, touch, latch };

struct ArmedTarget {
    AutomationTarget target;
    ArmMode mode = ArmMode::off;
    bool trim = false;
    friend bool operator==(const ArmedTarget&, const ArmedTarget&) = default;
};

// One write pass that ended: its revision (on main, or on the auditioned
// proposal), or the refusal (errorCode set, revision empty).
struct PassEndedEvent {
    AutomationTarget target;
    std::string laneId;
    ArmMode mode = ArmMode::off;
    bool trim = false;
    std::optional<std::string> revision;
    std::size_t captured = 0;
    std::uint64_t thinned = 0;
    std::optional<std::string> errorCode;
    std::string errorMessage;
};

// Thrown by a port. Codes: not_found (a target entity the heard document does
// not hold), too_many_armed, invalid_params, or whatever the port cannot do.
class AutomationPortError : public std::runtime_error {
public:
    AutomationPortError(std::string code, const std::string& message)
        : std::runtime_error(message), code_(std::move(code)) {}

    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

class AutomationPort {
public:
    virtual ~AutomationPort() = default;

    // Arms (off: disarms) every listed target, all or nothing, with `actor` the
    // actor of their passes' revisions; returns the whole arm state sorted by
    // ref, then param.
    virtual std::vector<ArmedTarget> arm(const std::vector<AutomationTarget>& targets, ArmMode mode, bool trim,
                                         const std::string& actor) = 0;
    // The arm state, sorted by ref, then param.
    virtual std::vector<ArmedTarget> armState() = 0;
    // The passes that ended since the last call, in commit order.
    virtual std::vector<PassEndedEvent> takeEndedPasses() = 0;
};

}  // namespace siann::protocol
