// An accepted socket descriptor until something else owns it (security review of
// m7-lan-mode: the LAN listener's accept path must close a descriptor exactly
// once). Header only, so the test drives it without a socket.
#pragma once

#include <utility>

namespace siann::protocol::detail {

// Closes `fd` with `close` when it goes, unless handedOver() was called first.
// A descriptor's number is reused by the next accept as soon as it is closed:
// closing one a second time closes another connection's socket.
template <typename Fd, typename Close>
class AcceptedDescriptor {
public:
    AcceptedDescriptor(Fd fd, Close close) : fd_(fd), close_(std::move(close)) {}
    ~AcceptedDescriptor() {
        if (owned_) {
            close_(fd_);
        }
    }
    AcceptedDescriptor(const AcceptedDescriptor&) = delete;
    AcceptedDescriptor& operator=(const AcceptedDescriptor&) = delete;

    Fd get() const noexcept { return fd_; }
    bool owned() const noexcept { return owned_; }

    // Closes it now; the destructor does nothing more.
    void closeNow() {
        if (owned_) {
            owned_ = false;
            close_(fd_);
        }
    }

    // The descriptor is somebody else's from here: call it BEFORE the call that
    // takes it, when that call closes the descriptor on its own failure.
    Fd handedOver() noexcept {
        owned_ = false;
        return fd_;
    }

private:
    Fd fd_;
    Close close_;
    bool owned_ = true;
};

}  // namespace siann::protocol::detail
