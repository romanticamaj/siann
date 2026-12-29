// The accepted descriptor's guard (security review of m7-lan-mode): a descriptor
// is closed exactly once, whoever closes it.

#include <catch2/catch_test_macros.hpp>

#include <memory>
#include <vector>

#include "lan_descriptor.hpp"

using siann::protocol::detail::AcceptedDescriptor;

namespace {

struct Closes {
    std::vector<int> fds;
    auto closer() {
        return [this](int fd) { fds.push_back(fd); };
    }
};

// ix::createSocket as the listener meets it: it takes the descriptor, and when
// the socket's init fails it closes the descriptor itself and returns null.
std::unique_ptr<int> createSocketThatFails(int fd, Closes& closes) {
    closes.fds.push_back(fd);
    return nullptr;
}

}  // namespace

TEST_CASE("an accepted descriptor nobody took is closed once", "[lan][admission][descriptor]") {
    Closes closes;
    {
        AcceptedDescriptor descriptor(7, closes.closer());
        CHECK(descriptor.owned());
        CHECK(descriptor.get() == 7);
    }
    CHECK(closes.fds == std::vector<int>{7});
}

TEST_CASE("a refused descriptor is closed at once and not again", "[lan][admission][descriptor]") {
    Closes closes;
    {
        AcceptedDescriptor descriptor(7, closes.closer());
        descriptor.closeNow();
        CHECK(closes.fds == std::vector<int>{7});
        descriptor.closeNow();
    }
    CHECK(closes.fds == std::vector<int>{7});
}

TEST_CASE("a descriptor handed to a socket that fails to start is not closed a second time",
          "[lan][admission][descriptor]") {
    Closes closes;
    {
        AcceptedDescriptor descriptor(7, closes.closer());
        // Handed over before the call, as the listener does.
        const auto socket = createSocketThatFails(descriptor.handedOver(), closes);
        CHECK(socket == nullptr);
        CHECK_FALSE(descriptor.owned());
    }
    // Once, by the socket: the number may be another connection's by now.
    CHECK(closes.fds == std::vector<int>{7});
}
