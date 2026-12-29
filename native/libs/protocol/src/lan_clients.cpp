// The paired LAN clients (docs/schemas/protocol-lan-v0.md, Client tokens):
// <lan-state>/clients.json keeps each client's sha256 token hash, never the
// token, written atomically and readable by its owner only on POSIX.

#include <algorithm>
#include <array>
#include <exception>
#include <filesystem>
#include <iostream>
#include <string>
#include <system_error>

#include "lan_internal.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/json.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/io/durable_file.hpp"

namespace siann::protocol::detail {

namespace {

using json::Array;
using json::Object;
using json::Value;

constexpr std::string_view kClientsSchema = "siann.lan.clients.v1";
// lastSeenAt is written back at most this often, so a busy client does not
// rewrite the file on every request; it is far below the 90-day expiry.
constexpr std::chrono::hours kSeenGranularity{1};

std::string hexOf(const std::uint8_t* bytes, std::size_t size) {
    static constexpr char digits[] = "0123456789abcdef";
    std::string out;
    out.reserve(size * 2);
    for (std::size_t i = 0; i < size; ++i) {
        out.push_back(digits[bytes[i] >> 4]);
        out.push_back(digits[bytes[i] & 0x0F]);
    }
    return out;
}

bool sameText(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) {
        return false;
    }
    unsigned char diff = 0;
    for (std::size_t i = 0; i < a.size(); ++i) {
        diff = static_cast<unsigned char>(diff | (static_cast<unsigned char>(a[i]) ^ static_cast<unsigned char>(b[i])));
    }
    return diff == 0;
}

std::string tokenHash(std::string_view token) {
    return hash::formatHash(hash::sha256(token));
}

[[noreturn]] void unusable(const std::filesystem::path& file, const std::string& why) {
    throw LanLaunchError("lan_state_unusable", file.string() + ": " + why);
}

const std::string& stringField(const Value& entry, const char* key, const std::filesystem::path& file) {
    const Value* member = entry.find(key);
    if (member == nullptr || member->kind() != Value::Kind::string) {
        unusable(file, std::string("a client without a string ") + key);
    }
    return member->asString();
}

}  // namespace

LanClients::LanClients(std::filesystem::path file, WallClock clock, RandomSource random, StateWriter writer)
    : file_(std::move(file)),
      clock_(std::move(clock)),
      random_(std::move(random)),
      writer_(writer ? std::move(writer) : StateWriter(writePrivateFile)) {}

void LanClients::load() {
    std::lock_guard lock(mutex_);
    clients_.clear();
    std::error_code ec;
    if (!std::filesystem::exists(file_, ec)) {
        return;
    }
    std::string text;
    try {
        text = io::readFile(file_);
    } catch (const io::IoError& e) {
        unusable(file_, e.what());
    }
    Value parsed;
    try {
        parsed = json::parse(text);
    } catch (const json::ParseError& e) {
        unusable(file_, e.what());
    }
    const Value* schema = parsed.kind() == Value::Kind::object ? parsed.find("schema") : nullptr;
    const Value* list = parsed.kind() == Value::Kind::object ? parsed.find("clients") : nullptr;
    if (schema == nullptr || schema->kind() != Value::Kind::string || schema->asString() != kClientsSchema ||
        list == nullptr || list->kind() != Value::Kind::array) {
        unusable(file_, "not a siann.lan.clients.v1 file");
    }
    for (const Value& entry : list->asArray()) {
        if (entry.kind() != Value::Kind::object) {
            unusable(file_, "a client is not an object");
        }
        LanClient client;
        client.clientId = stringField(entry, "clientId", file_);
        client.name = stringField(entry, "name", file_);
        const std::optional<LanScope> scope = parseLanScope(stringField(entry, "scope", file_));
        if (!scope) {
            unusable(file_, "a client with an unknown scope");
        }
        client.scope = *scope;
        client.tokenHash = stringField(entry, "tokenHash", file_);
        client.createdAt = stringField(entry, "createdAt", file_);
        client.lastSeenAt = stringField(entry, "lastSeenAt", file_);
        if (!hash::parseHash(client.tokenHash) || !parseUtc(client.createdAt) || !parseUtc(client.lastSeenAt)) {
            unusable(file_, "a client with a malformed hash or time");
        }
        clients_.push_back(std::move(client));
    }
    expireLocked();
    if (dirty_) {
        // A client that expired is still in the file, and the next launch may
        // not see it as expired (a clock set back): no listener over that.
        unusable(file_, "cannot be written without the expired clients");
    }
}

void LanClients::forgetAll() {
    std::lock_guard lock(mutex_);
    for (const LanClient& client : clients_) {
        removed_.push_back(client.clientId);
        unwritten_.push_back(client.clientId);
    }
    clients_.clear();
    if (!saveLocked()) {
        unusable(file_, "cannot be written without the forgotten clients");
    }
}

std::optional<LanClients::Paired> LanClients::add(LanScope scope, std::string name) {
    std::array<std::uint8_t, 32> tokenBytes{};
    std::array<std::uint8_t, 8> idBytes{};
    random_(tokenBytes.data(), tokenBytes.size());
    random_(idBytes.data(), idBytes.size());
    std::lock_guard lock(mutex_);
    expireLocked();
    if (clients_.size() >= kMaxLanClients) {
        return std::nullopt;
    }
    Paired out;
    out.token = hexOf(tokenBytes.data(), tokenBytes.size());
    std::fill(tokenBytes.begin(), tokenBytes.end(), std::uint8_t{0});
    std::string id = "lan_" + hexOf(idBytes.data(), idBytes.size());
    while (std::any_of(clients_.begin(), clients_.end(), [&](const LanClient& c) { return c.clientId == id; })) {
        random_(idBytes.data(), idBytes.size());
        id = "lan_" + hexOf(idBytes.data(), idBytes.size());
    }
    const std::string now = formatUtc(clock_());
    out.client = LanClient{std::move(id), std::move(name), scope, tokenHash(out.token), now, now};
    const bool behind = dirty_;
    clients_.push_back(out.client);
    if (!saveLocked()) {
        // Not paired: a client the file does not hold would vanish at the next
        // restart. The file is as far behind as it was before.
        clients_.pop_back();
        dirty_ = behind;
        throw LanStateError(file_.string() + ": the new client could not be written");
    }
    return out;
}

std::optional<LanClient> LanClients::authenticate(std::string_view token) {
    const std::string presented = tokenHash(token);
    std::lock_guard lock(mutex_);
    expireLocked();
    // Every stored hash is compared, so the time does not depend on which matched.
    LanClient* found = nullptr;
    for (LanClient& client : clients_) {
        if (sameText(client.tokenHash, presented) && found == nullptr) {
            found = &client;
        }
    }
    if (found == nullptr) {
        return std::nullopt;
    }
    const auto now = clock_();
    const auto seen = parseUtc(found->lastSeenAt);
    if (!seen || now - *seen >= kSeenGranularity) {
        found->lastSeenAt = formatUtc(now);
        // A failed write only leaves the file with an older lastSeenAt (the
        // token would expire sooner, not later); it is tried again.
        saveLocked();
    }
    return *found;
}

std::optional<LanClient> LanClients::find(std::string_view clientId) {
    std::lock_guard lock(mutex_);
    expireLocked();
    for (const LanClient& client : clients_) {
        if (client.clientId == clientId) {
            return client;
        }
    }
    return std::nullopt;
}

LanClients::Revocation LanClients::revoke(std::string_view clientId) {
    std::lock_guard lock(mutex_);
    const auto it = std::find_if(clients_.begin(), clients_.end(),
                                 [&](const LanClient& client) { return client.clientId == clientId; });
    if (it == clients_.end()) {
        // Removed already, perhaps by a revocation whose write failed: that
        // write is tried again, and the caller learns whether it is on disk.
        const bool known = std::find(unwritten_.begin(), unwritten_.end(), clientId) != unwritten_.end();
        const bool durable = !dirty_ || saveLocked();
        return Revocation{known, durable};
    }
    // Out of memory first: from here the token and the id are refused, whatever
    // the write does.
    removed_.push_back(it->clientId);
    unwritten_.push_back(it->clientId);
    clients_.erase(it);
    return Revocation{true, saveLocked()};
}

bool LanClients::dirty() {
    std::lock_guard lock(mutex_);
    return dirty_;
}

bool LanClients::flush() {
    std::lock_guard lock(mutex_);
    return !dirty_ || saveLocked();
}

std::vector<LanClient> LanClients::list() {
    std::lock_guard lock(mutex_);
    expireLocked();
    return clients_;
}

std::size_t LanClients::size() {
    std::lock_guard lock(mutex_);
    expireLocked();
    return clients_.size();
}

bool LanClients::anyApprover() {
    std::lock_guard lock(mutex_);
    expireLocked();
    return std::any_of(clients_.begin(), clients_.end(),
                       [](const LanClient& client) { return client.scope == LanScope::approve; });
}

std::vector<std::string> LanClients::takeRemoved() {
    std::lock_guard lock(mutex_);
    expireLocked();
    std::vector<std::string> out;
    out.swap(removed_);
    return out;
}

void LanClients::expireLocked() {
    const auto now = clock_();
    const std::size_t before = clients_.size();
    clients_.erase(std::remove_if(clients_.begin(), clients_.end(),
                                  [&](const LanClient& client) {
                                      const auto seen = parseUtc(client.lastSeenAt);
                                      if (seen && now - *seen < kLanTokenIdle) {
                                          return false;
                                      }
                                      removed_.push_back(client.clientId);
                                      unwritten_.push_back(client.clientId);
                                      return true;
                                  }),
                   clients_.end());
    if (clients_.size() != before) {
        saveLocked();
    }
}

bool LanClients::saveLocked() {
    // Behind until the write has succeeded: a write that throws must not leave
    // the file looking current.
    const bool wasBehind = dirty_;
    dirty_ = true;
    try {
        writeLocked();
    } catch (const std::exception& e) {
        if (!wasBehind) {
            // Once per failure, not per retry. No token and no hash.
            std::cerr << "siann-engine: lan: the paired clients could not be written (" << e.what()
                      << "); a client removed since would be read back by a restart until a write succeeds\n";
        }
        return false;
    } catch (...) {
        return false;
    }
    dirty_ = false;
    unwritten_.clear();
    return true;
}

void LanClients::writeLocked() {
    Array list;
    for (const LanClient& client : clients_) {
        list.push_back(Value(Object{{"clientId", Value(client.clientId)},
                                    {"name", Value(client.name)},
                                    {"scope", Value(std::string(lanScopeName(client.scope)))},
                                    {"tokenHash", Value(client.tokenHash)},
                                    {"createdAt", Value(client.createdAt)},
                                    {"lastSeenAt", Value(client.lastSeenAt)}}));
    }
    writer_(file_, jcs::canonicalize(Value(Object{{"schema", Value(std::string(kClientsSchema))},
                                                           {"clients", Value(std::move(list))}})) +
                                "\n");
}

}  // namespace siann::protocol::detail
