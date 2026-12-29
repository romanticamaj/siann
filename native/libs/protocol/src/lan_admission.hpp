#pragma once

// The LAN listener's connection budget (docs/schemas/protocol-lan-v0.md, The
// LAN listener; security review of m7-lan-mode, findings 2 and 3). Every TCP
// connection is counted from the moment it is accepted, before its TLS
// handshake: a connection that has not presented a valid credential holds one
// of a reserve that is smaller than the listener's connections, and one address
// holds only part of that reserve. Internal to siann-protocol; no socket here,
// so the tests drive it on its own.

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <map>
#include <mutex>
#include <string>

namespace siann::protocol::detail {

struct AdmissionLimits {
    // Every connection of the listener, authenticated or not.
    std::size_t connections = 32;
    // The connections that have not authenticated: in the TLS handshake, reading
    // a request, being answered over plain HTTP, or an upgraded WebSocket before
    // its auth frame. Kept below `connections`, whatever is asked for.
    std::size_t unauthenticated = 16;
    // The unauthenticated connections of one remote address.
    std::size_t unauthenticatedPerAddress = 8;
};

// Safe from any thread.
class LanAdmission {
public:
    using Slot = std::uint64_t;  // never 0

    enum class Verdict {
        admitted,
        connection_limit,       // the listener's connections are all taken
        unauthenticated_limit,  // the reserve of unauthenticated connections is taken
        address_limit,          // this address holds its share of the reserve
    };

    struct Admitted {
        Verdict verdict = Verdict::admitted;
        Slot slot = 0;  // set when admitted
    };

    struct Counts {
        std::size_t connections = 0;
        std::size_t unauthenticated = 0;
    };

    explicit LanAdmission(AdmissionLimits limits) : limits_(limits) {
        // A peer that holds no token never takes the last connection.
        limits_.unauthenticated =
            std::min(limits_.unauthenticated, limits_.connections == 0 ? std::size_t{0} : limits_.connections - 1);
        limits_.unauthenticatedPerAddress = std::min(limits_.unauthenticatedPerAddress, limits_.unauthenticated);
    }

    // At accept time, before anything is read from the connection: a slot, or
    // the limit it is over. A refused connection is closed at once and holds
    // nothing.
    Admitted admit(const std::string& address) {
        std::lock_guard lock(mutex_);
        if (slots_.size() >= limits_.connections) {
            return Admitted{Verdict::connection_limit, 0};
        }
        if (unauthenticated_ >= limits_.unauthenticated) {
            return Admitted{Verdict::unauthenticated_limit, 0};
        }
        const auto held = perAddress_.find(address);
        if (held != perAddress_.end() && held->second >= limits_.unauthenticatedPerAddress) {
            return Admitted{Verdict::address_limit, 0};
        }
        if (limits_.unauthenticatedPerAddress == 0) {
            return Admitted{Verdict::address_limit, 0};
        }
        const Slot slot = next_++;
        slots_.emplace(slot, Entry{address, true});
        ++unauthenticated_;
        ++perAddress_[address];
        return Admitted{Verdict::admitted, slot};
    }

    // The connection presented a valid credential: it leaves the reserve and
    // keeps its place among the listener's connections. Once per slot; a slot
    // that is closed or unknown is ignored.
    void authenticated(Slot slot) {
        std::lock_guard lock(mutex_);
        const auto it = slots_.find(slot);
        if (it != slots_.end()) {
            leaveReserve(it->second);
        }
    }

    // The connection is gone, in whatever phase.
    void closed(Slot slot) {
        std::lock_guard lock(mutex_);
        const auto it = slots_.find(slot);
        if (it == slots_.end()) {
            return;
        }
        leaveReserve(it->second);
        slots_.erase(it);
    }

    Counts counts() const {
        std::lock_guard lock(mutex_);
        return Counts{slots_.size(), unauthenticated_};
    }

    std::size_t unauthenticatedFrom(const std::string& address) const {
        std::lock_guard lock(mutex_);
        const auto held = perAddress_.find(address);
        return held == perAddress_.end() ? 0 : held->second;
    }

    const AdmissionLimits& limits() const noexcept { return limits_; }

private:
    struct Entry {
        std::string address;
        bool unauthenticated = true;
    };

    // Under mutex_.
    void leaveReserve(Entry& entry) {
        if (!entry.unauthenticated) {
            return;
        }
        entry.unauthenticated = false;
        --unauthenticated_;
        const auto held = perAddress_.find(entry.address);
        if (held != perAddress_.end() && --held->second == 0) {
            perAddress_.erase(held);
        }
    }

    AdmissionLimits limits_;
    mutable std::mutex mutex_;
    std::map<Slot, Entry> slots_;
    std::map<std::string, std::size_t> perAddress_;
    std::size_t unauthenticated_ = 0;
    Slot next_ = 1;
};

}  // namespace siann::protocol::detail
