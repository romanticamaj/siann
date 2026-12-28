#pragma once

// A bounce port that stands for the engine host (m6c-bounce): it hands the job the
// buffers a test chose, refuses with a code, fails its render with an EngineError
// code, or renders until it is cancelled.

#include <atomic>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "siann/engine/offline.hpp"
#include "siann/media/audio.hpp"
#include "siann/protocol/bounce_port.hpp"

namespace siann::protocol::testing {

// The engine host's part, faked: the buffers it renders, a refusal, a failure, or
// a render that waits for its cancel.
class FakeBounce final : public protocol::BouncePort {
public:
    std::vector<media::AudioBuffer> outputs;
    std::string refuse;         // beginBounce throws BouncePortError with it
    std::string engineFailure;  // render throws engine::EngineError with it
    bool waitForCancel = false;
    int begins = 0;
    int ends = 0;
    std::optional<protocol::BounceSpec> last;
    std::atomic<bool> rendering{false};

    std::unique_ptr<protocol::BounceRender> beginBounce(const protocol::BounceSpec& spec) override {
        if (!refuse.empty()) {
            throw protocol::BouncePortError(refuse, "refused by the fake");
        }
        ++begins;
        last = spec;
        return std::make_unique<Render>(*this);
    }
    void endBounce() override { ++ends; }

private:
    class Render final : public protocol::BounceRender {
    public:
        explicit Render(FakeBounce& owner) : owner_(owner) {}
        std::vector<media::AudioBuffer> render(
            const std::atomic<bool>& cancel,
            const std::function<void(std::int64_t, std::int64_t)>& progress) override {
            owner_.rendering = true;
            progress(1, 2);
            while (owner_.waitForCancel && !cancel.load()) {
                std::this_thread::yield();
            }
            if (!owner_.engineFailure.empty()) {
                throw engine::EngineError(owner_.engineFailure, "the fake's render failed");
            }
            progress(2, 2);
            return owner_.outputs;
        }

    private:
        FakeBounce& owner_;
    };
};

}  // namespace siann::protocol::testing
