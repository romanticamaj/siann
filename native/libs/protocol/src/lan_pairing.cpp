// Pairing codes (docs/schemas/protocol-lan-v0.md, Pairing): one outstanding
// code at a time, single-use, 300 seconds on the injected clock, void after 5
// failed attempts, and at most 10 pairing requests a minute over all peers.

#include <array>
#include <cctype>
#include <string>

#include "lan_internal.hpp"
#include "siann/hash/json.hpp"

namespace siann::protocol::detail {

namespace {

constexpr std::string_view kCrockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

// Constant-time comparison of two equal-length codes.
bool sameCode(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) {
        return false;
    }
    unsigned char diff = 0;
    for (std::size_t i = 0; i < a.size(); ++i) {
        diff = static_cast<unsigned char>(diff | (static_cast<unsigned char>(a[i]) ^ static_cast<unsigned char>(b[i])));
    }
    return diff == 0;
}

}  // namespace

std::string formatPairingCode(const std::array<std::uint8_t, 5>& bits) {
    std::uint64_t value = 0;
    for (const std::uint8_t byte : bits) {
        value = (value << 8) | byte;
    }
    std::string symbols(8, '0');
    for (int i = 7; i >= 0; --i) {
        symbols[static_cast<std::size_t>(i)] = kCrockford[value & 0x1F];
        value >>= 5;
    }
    return symbols.substr(0, 4) + "-" + symbols.substr(4);
}

std::optional<std::string> normalizePairingCode(std::string_view typed) {
    std::string out;
    for (const char raw : typed) {
        if (raw == '-' || raw == ' ') {
            continue;
        }
        char c = static_cast<char>(std::toupper(static_cast<unsigned char>(raw)));
        if (c == 'O') {
            c = '0';
        } else if (c == 'I' || c == 'L') {
            c = '1';
        }
        if (kCrockford.find(c) == std::string_view::npos || out.size() == 8) {
            return std::nullopt;
        }
        out.push_back(c);
    }
    if (out.size() != 8) {
        return std::nullopt;
    }
    return out;
}

LanPairing::LanPairing(SteadyClock clock, RandomSource random) : clock_(std::move(clock)), random_(std::move(random)) {}

LanPairing::Code LanPairing::start(LanScope scope, std::optional<std::string> name, std::string madeBy) {
    std::array<std::uint8_t, 5> bits{};
    random_(bits.data(), bits.size());
    std::lock_guard lock(mutex_);
    current_ = Code{formatPairingCode(bits), scope, std::move(name), kPairingCodeLifetime, std::move(madeBy)};
    symbols_ = normalizePairingCode(current_.code);
    madeAt_ = clock_();
    failures_ = 0;
    return current_;
}

void LanPairing::cancel() {
    std::lock_guard lock(mutex_);
    symbols_.reset();
}

bool LanPairing::cancelMadeBy(std::string_view clientId) {
    std::lock_guard lock(mutex_);
    if (!symbols_ || clientId.empty() || current_.madeBy != clientId) {
        return false;
    }
    symbols_.reset();
    return true;
}

std::optional<LanPairing::Code> LanPairing::live() const {
    if (!symbols_) {
        return std::nullopt;
    }
    const auto age = clock_() - madeAt_;
    if (age >= kPairingCodeLifetime) {
        return std::nullopt;
    }
    Code out = current_;
    out.expiresIn = std::chrono::duration_cast<std::chrono::milliseconds>(kPairingCodeLifetime - age);
    return out;
}

std::optional<LanPairing::Code> LanPairing::outstanding() const {
    std::lock_guard lock(mutex_);
    return live();
}

bool LanPairing::admit(std::chrono::seconds& retryAfter) {
    std::lock_guard lock(mutex_);
    const auto now = clock_();
    while (!requests_.empty() && now - requests_.front() >= kPairingWindow) {
        requests_.pop_front();
    }
    if (requests_.size() >= kPairingRequestsPerWindow) {
        const auto wait = kPairingWindow - (now - requests_.front());
        retryAfter = std::chrono::ceil<std::chrono::seconds>(wait);
        if (retryAfter < std::chrono::seconds(1)) {
            retryAfter = std::chrono::seconds(1);
        }
        return false;
    }
    requests_.push_back(now);
    return true;
}

std::optional<LanPairing::Code> LanPairing::attempt(std::string_view typed) {
    std::lock_guard lock(mutex_);
    const std::optional<Code> code = live();
    const std::optional<std::string> given = normalizePairingCode(typed);
    // The comparison runs whatever was typed, against a code-length string.
    const std::string expected = code ? *symbols_ : std::string(8, '0');
    const bool match = sameCode(given ? *given : std::string(8, '!'), expected) && code.has_value() && given.has_value();
    if (match) {
        return code;
    }
    if (code) {
        ++failures_;
        if (failures_ >= kPairingAttempts) {
            symbols_.reset();
        }
    }
    return std::nullopt;
}

void LanPairing::consume() {
    std::lock_guard lock(mutex_);
    symbols_.reset();
}

std::optional<PairBody> parsePairBody(std::string_view body) {
    if (body.size() > kPairBodyLimit) {
        return std::nullopt;
    }
    json::Value parsed;
    try {
        parsed = json::parse(body);
    } catch (const json::ParseError&) {
        return std::nullopt;
    }
    if (parsed.kind() != json::Value::Kind::object) {
        return std::nullopt;
    }
    PairBody out;
    for (const auto& [key, value] : parsed.asObject()) {
        if (key == "code") {
            if (value.kind() != json::Value::Kind::string || value.asString().empty() || value.asString().size() > 32) {
                return std::nullopt;
            }
            out.code = value.asString();
        } else if (key == "name") {
            if (value.kind() != json::Value::Kind::string) {
                return std::nullopt;
            }
            out.name = value.asString();
        } else {
            return std::nullopt;
        }
    }
    if (out.code.empty()) {
        return std::nullopt;
    }
    return out;
}

}  // namespace siann::protocol::detail
