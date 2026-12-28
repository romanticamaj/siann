#pragma once

// The protocol server's way to a bounce of the live graph (m6c-bounce; architecture
// spec, "Graph ownership", Bounce, and "Commands and jobs", Jobs v0, bounce;
// docs/schemas/protocol-core-v0.md, render.bounce). The engine host implements it
// and hands it to the server in ServerOptions::bouncePort; without one,
// render.bounce is bounce_unavailable and features.bounce is false.
//
// beginBounce() and endBounce() run on the command thread: beginBounce() takes the
// live graph offline (the transport stops, the device stops) or refuses with
// BouncePortError (recording, audition_active, gesture_open, not_found,
// invalid_params, bounce_active), the code the server passes through; it returns the render the
// jobs worker (the offline-render thread) runs once. A head whose graph cannot be
// built is not a refusal: the port gives back what it took and returns a render
// that throws the EngineError code, so the job fails (Bounce, item 5).
// endBounce() gives the graph back after the render returned or was never run,
// success or failure.

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "siann/media/audio.hpp"

namespace siann::protocol {

class BouncePortError : public std::runtime_error {
public:
    BouncePortError(std::string code, const std::string& message)
        : std::runtime_error(message), code_(std::move(code)) {}
    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

// What render.bounce asked for, already checked by the server: targets are 1 to
// 256 unique "mix", "track:<id>" or "bus:<id>" of the head document.
struct BounceSpec {
    std::int64_t start = 0;
    std::optional<std::int64_t> frames;  // empty: to the end of the document
    std::vector<std::string> targets;
};

class BounceRender {
public:
    virtual ~BounceRender() = default;
    // On the jobs worker: the outputs in the targets' order, each stereo at the
    // session rate. Reads `cancel` between blocks (then throws BouncePortError
    // cancelled); calls progress(output frames done, frames). Throws
    // BouncePortError or engine::EngineError on a failure.
    virtual std::vector<media::AudioBuffer> render(
        const std::atomic<bool>& cancel, const std::function<void(std::int64_t, std::int64_t)>& progress) = 0;
};

class BouncePort {
public:
    virtual ~BouncePort() = default;
    virtual std::unique_ptr<BounceRender> beginBounce(const BounceSpec& spec) = 0;
    virtual void endBounce() = 0;
};

}  // namespace siann::protocol
