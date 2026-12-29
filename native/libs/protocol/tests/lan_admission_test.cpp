// The LAN listener's connection budget on its own (security review of
// m7-lan-mode, finding 2; docs/schemas/protocol-lan-v0.md, The LAN listener):
// every connection is counted from accept, the ones that have not
// authenticated against a reserve below the listener's connections, and one
// address against its share of that reserve. No socket and no clock here.

#include <catch2/catch_test_macros.hpp>

#include <cstddef>
#include <string>
#include <vector>

#include "lan_admission.hpp"
#include "siann/protocol/transport.hpp"

using siann::protocol::TlsListenOptions;
using siann::protocol::detail::AdmissionLimits;
using siann::protocol::detail::LanAdmission;
using Verdict = siann::protocol::detail::LanAdmission::Verdict;

namespace {

// `count` connections from `address`, each of which must be admitted.
std::vector<LanAdmission::Slot> admitAll(LanAdmission& admission, const std::string& address, std::size_t count) {
    std::vector<LanAdmission::Slot> slots;
    for (std::size_t i = 0; i < count; ++i) {
        const LanAdmission::Admitted admitted = admission.admit(address);
        REQUIRE(admitted.verdict == Verdict::admitted);
        REQUIRE(admitted.slot != 0);
        slots.push_back(admitted.slot);
    }
    return slots;
}

}  // namespace

TEST_CASE("the listener's defaults keep the unauthenticated reserve below its connections", "[lan][admission]") {
    const TlsListenOptions options;
    CHECK(options.maxConnections == 32);
    CHECK(options.maxUnauthenticated == 16);
    CHECK(options.maxUnauthenticatedPerAddress == 8);
    CHECK(options.maxUnauthenticated < options.maxConnections);
    CHECK(options.maxUnauthenticatedPerAddress < options.maxUnauthenticated);
    const AdmissionLimits limits;
    CHECK(limits.connections == options.maxConnections);
    CHECK(limits.unauthenticated == options.maxUnauthenticated);
    CHECK(limits.unauthenticatedPerAddress == options.maxUnauthenticatedPerAddress);
}

TEST_CASE("one address is refused past its share of the reserve, and others are not", "[lan][admission]") {
    LanAdmission admission(AdmissionLimits{32, 16, 4});
    admitAll(admission, "192.168.1.50", 4);
    const LanAdmission::Admitted fifth = admission.admit("192.168.1.50");
    CHECK(fifth.verdict == Verdict::address_limit);
    CHECK(fifth.slot == 0);
    // A refused connection holds nothing.
    CHECK(admission.counts().connections == 4);
    CHECK(admission.counts().unauthenticated == 4);
    CHECK(admission.unauthenticatedFrom("192.168.1.50") == 4);
    // Another address still has its own share.
    admitAll(admission, "192.168.1.51", 4);
    CHECK(admission.admit("192.168.1.51").verdict == Verdict::address_limit);
    CHECK(admission.counts().unauthenticated == 8);
}

TEST_CASE("the reserve is refused whoever asks once the unauthenticated connections fill it", "[lan][admission]") {
    LanAdmission admission(AdmissionLimits{32, 8, 4});
    admitAll(admission, "192.168.1.50", 4);
    admitAll(admission, "192.168.1.51", 4);
    // A third address, with none of its own.
    const LanAdmission::Admitted refused = admission.admit("192.168.1.52");
    CHECK(refused.verdict == Verdict::unauthenticated_limit);
    CHECK(refused.slot == 0);
    CHECK(admission.counts().connections == 8);
    CHECK(admission.unauthenticatedFrom("192.168.1.52") == 0);
}

TEST_CASE("a slot leaves the reserve on authentication and keeps its connection", "[lan][admission]") {
    LanAdmission admission(AdmissionLimits{32, 4, 4});
    const std::vector<LanAdmission::Slot> slots = admitAll(admission, "192.168.1.50", 4);
    REQUIRE(admission.admit("192.168.1.50").verdict == Verdict::unauthenticated_limit);

    admission.authenticated(slots[0]);
    CHECK(admission.counts().connections == 4);
    CHECK(admission.counts().unauthenticated == 3);
    CHECK(admission.unauthenticatedFrom("192.168.1.50") == 3);
    // Once per slot.
    admission.authenticated(slots[0]);
    CHECK(admission.counts().unauthenticated == 3);

    const std::vector<LanAdmission::Slot> next = admitAll(admission, "192.168.1.50", 1);
    CHECK(admission.admit("192.168.1.50").verdict == Verdict::unauthenticated_limit);

    // The authenticated connection closes: one connection less, the reserve as it was.
    admission.closed(slots[0]);
    CHECK(admission.counts().connections == 4);
    CHECK(admission.counts().unauthenticated == 4);
    admission.authenticated(slots[0]);  // closed: ignored
    admission.authenticated(999);       // unknown: ignored
    CHECK(admission.counts().unauthenticated == 4);
    (void)next;
}

TEST_CASE("a slot is given back only by its close, once", "[lan][admission]") {
    LanAdmission admission(AdmissionLimits{32, 2, 2});
    const std::vector<LanAdmission::Slot> slots = admitAll(admission, "10.0.0.7", 2);
    REQUIRE(admission.admit("10.0.0.7").verdict != Verdict::admitted);

    admission.closed(slots[1]);
    CHECK(admission.counts().connections == 1);
    CHECK(admission.counts().unauthenticated == 1);
    CHECK(admission.unauthenticatedFrom("10.0.0.7") == 1);
    admission.closed(slots[1]);  // again: nothing
    admission.closed(12345);     // unknown: nothing
    CHECK(admission.counts().connections == 1);
    CHECK(admission.counts().unauthenticated == 1);

    admitAll(admission, "10.0.0.7", 1);
    CHECK(admission.admit("10.0.0.7").verdict != Verdict::admitted);
    admission.closed(slots[0]);
    CHECK(admission.unauthenticatedFrom("10.0.0.7") == 1);
}

TEST_CASE("authenticated connections fill the listener and leave no room for anyone", "[lan][admission]") {
    LanAdmission admission(AdmissionLimits{4, 3, 3});
    for (int i = 0; i < 4; ++i) {
        const std::vector<LanAdmission::Slot> slot = admitAll(admission, "192.168.1.50", 1);
        admission.authenticated(slot[0]);
    }
    CHECK(admission.counts().connections == 4);
    CHECK(admission.counts().unauthenticated == 0);
    CHECK(admission.admit("192.168.1.50").verdict == Verdict::connection_limit);
    CHECK(admission.admit("192.168.1.99").verdict == Verdict::connection_limit);
}

TEST_CASE("the reserve is kept below the connections and the share within the reserve, whatever is asked",
          "[lan][admission]") {
    {
        // A reserve as large as the listener would let a peer with no token take every connection.
        LanAdmission admission(AdmissionLimits{8, 8, 8});
        CHECK(admission.limits().unauthenticated == 7);
        CHECK(admission.limits().unauthenticatedPerAddress == 7);
        admitAll(admission, "192.168.1.50", 7);
        CHECK(admission.admit("192.168.1.50").verdict == Verdict::unauthenticated_limit);
        CHECK(admission.admit("192.168.1.51").verdict == Verdict::unauthenticated_limit);
    }
    {
        LanAdmission admission(AdmissionLimits{8, 100, 100});
        CHECK(admission.limits().unauthenticated == 7);
    }
    {
        LanAdmission admission(AdmissionLimits{8, 4, 50});
        CHECK(admission.limits().unauthenticatedPerAddress == 4);
    }
    {
        // No reserve at all: nobody new gets in.
        LanAdmission admission(AdmissionLimits{8, 0, 4});
        CHECK(admission.admit("192.168.1.50").verdict != Verdict::admitted);
        CHECK(admission.counts().connections == 0);
    }
}
