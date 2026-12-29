// LAN mode's state directory and the names it is served under
// (docs/schemas/protocol-lan-v0.md, Opt-in and The LAN listener).

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <string>
#include <system_error>

#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#include "lan_internal.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/protocol/lan.hpp"

namespace siann::protocol {

LanLaunchError::LanLaunchError(std::string code, const std::string& message)
    : std::runtime_error(message), code_(std::move(code)) {}

std::string_view lanScopeName(LanScope scope) noexcept {
    switch (scope) {
        case LanScope::read_only: return "read_only";
        case LanScope::operate: return "operate";
        case LanScope::approve: return "approve";
    }
    return "read_only";
}

std::optional<LanScope> parseLanScope(std::string_view text) noexcept {
    if (text == "read_only") {
        return LanScope::read_only;
    }
    if (text == "operate") {
        return LanScope::operate;
    }
    if (text == "approve") {
        return LanScope::approve;
    }
    return std::nullopt;
}

bool isLoopbackAddress(std::string_view address) noexcept {
    if (address == "::1" || address == "[::1]" || address == "localhost") {
        return true;
    }
    // 127.0.0.0/8, written as an IPv4 address (not a name that starts with "127.").
    if (address.rfind("127.", 0) != 0) {
        return false;
    }
    int dots = 0;
    for (const char c : address) {
        if (c == '.') {
            ++dots;
        } else if (c < '0' || c > '9') {
            return false;
        }
    }
    return dots == 3;
}

LanNames lanNames(std::string_view hostName, const std::vector<std::string>& addresses, bool loopbackBind) {
    LanNames names;
    std::string host = detail::lowercase(hostName);
    while (!host.empty() && host.back() == '.') {
        host.pop_back();
    }
    if (!host.empty()) {
        constexpr std::string_view local = ".local";
        const bool endsLocal = host.size() > local.size() && host.compare(host.size() - local.size(), local.size(), local) == 0;
        names.dnsNames.push_back(host);
        // macOS names itself <name>.local already: no second .local.
        if (!endsLocal) {
            names.dnsNames.push_back(host + std::string(local));
        }
    }
    if (!loopbackBind) {
        for (const std::string& address : addresses) {
            if (!isLoopbackAddress(address) &&
                std::find(names.ipAddresses.begin(), names.ipAddresses.end(), address) == names.ipAddresses.end()) {
                names.ipAddresses.push_back(address);
            }
        }
    }
    return names;
}

std::vector<std::string> lanOrigins(const LanNames& names, std::uint16_t port) {
    std::vector<std::string> out;
    const std::string suffix = ":" + std::to_string(port);
    for (const std::string& name : names.dnsNames) {
        out.push_back("https://" + name + suffix);
    }
    for (const std::string& address : names.ipAddresses) {
        const bool v6 = address.find(':') != std::string::npos;
        out.push_back("https://" + (v6 ? "[" + address + "]" : address) + suffix);
    }
    return out;
}

namespace {

constexpr std::uint16_t kHttpsDefaultPort = 443;

// `given` is `allowed` ("<name>:<port>", with or without a scheme before it),
// or, when the listener's port is https's default, `allowed` without ":443".
bool sameAuthority(std::string_view allowed, std::uint16_t port, std::string_view given) {
    if (allowed == given) {
        return true;
    }
    constexpr std::string_view suffix = ":443";
    if (port != kHttpsDefaultPort || allowed.size() <= suffix.size() ||
        allowed.substr(allowed.size() - suffix.size()) != suffix) {
        return false;
    }
    return allowed.substr(0, allowed.size() - suffix.size()) == given;
}

}  // namespace

bool lanHostAllowed(const std::vector<std::string>& origins, std::uint16_t port, std::string_view host) {
    constexpr std::string_view scheme = "https://";
    if (host.empty()) {
        return false;
    }
    for (const std::string& origin : origins) {
        if (sameAuthority(std::string_view(origin).substr(scheme.size()), port, host)) {
            return true;
        }
    }
    return false;
}

bool lanOriginAllowed(const std::vector<std::string>& origins, std::uint16_t port, std::string_view origin) {
    for (const std::string& allowed : origins) {
        if (sameAuthority(allowed, port, origin)) {
            return true;
        }
    }
    return false;
}

void prepareLanStateDir(const std::filesystem::path& stateDir) {
    namespace fs = std::filesystem;
    std::error_code ec;
    if (!fs::exists(stateDir, ec)) {
#if defined(_WIN32)
        fs::create_directories(stateDir, ec);
#else
        if (!stateDir.parent_path().empty()) {
            fs::create_directories(stateDir.parent_path(), ec);
        }
        if (::mkdir(stateDir.c_str(), 0700) != 0) {
            ec = std::error_code(errno, std::generic_category());
        } else {
            ec.clear();
        }
#endif
        if (ec) {
            throw LanLaunchError("lan_state_unusable",
                                 "cannot create the LAN state directory " + stateDir.string() + " (" + ec.message() + ")");
        }
    }
    if (!fs::is_directory(stateDir, ec)) {
        throw LanLaunchError("lan_state_unusable", "the LAN state path " + stateDir.string() + " is not a directory");
    }
    if (detail::readableByOthers(stateDir)) {
        throw LanLaunchError("lan_state_insecure", "the LAN state directory " + stateDir.string() +
                                                       " is readable by group or others (chmod 700 it)");
    }
    const fs::path key = stateDir / std::string(detail::kKeyFile);
    if (fs::exists(key, ec) && detail::readableByOthers(key)) {
        throw LanLaunchError("lan_state_insecure",
                             "the LAN key " + key.string() + " is readable by group or others (chmod 600 it)");
    }
    // Writable: a probe file, removed at once.
    const fs::path probe = stateDir / ".siann-write-probe";
    try {
        detail::writePrivateFile(probe, "");
    } catch (const LanLaunchError&) {
        throw LanLaunchError("lan_state_unusable", "the LAN state directory " + stateDir.string() + " is not writable");
    }
    fs::remove(probe, ec);
}

namespace detail {

std::string lowercase(std::string_view text) {
    std::string out(text);
    std::transform(out.begin(), out.end(), out.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

bool readableByOthers(const std::filesystem::path& path) {
#if defined(_WIN32)
    (void)path;
    return false;  // the directory's own access control applies
#else
    struct stat info {};
    if (::stat(path.c_str(), &info) != 0) {
        return false;
    }
    return (info.st_mode & (S_IRWXG | S_IRWXO)) != 0;
#endif
}

void writePrivateFile(const std::filesystem::path& path, std::string_view data) {
    try {
#if !defined(_WIN32)
        // writeFileAtomic truncates "<name>.tmp" and keeps its mode, so creating it
        // 0600 first keeps the file the owner's from its first byte.
        const std::filesystem::path temp = path.string() + std::string(io::kTempSuffix);
        const int fd = ::open(temp.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
        if (fd < 0) {
            throw io::IoError(temp, "open failed");
        }
        const int changed = ::fchmod(fd, 0600);
        ::close(fd);
        if (changed != 0) {
            throw io::IoError(temp, "chmod failed");
        }
#endif
        io::writeFileAtomic(path, data);
    } catch (const io::IoError& e) {
        throw LanLaunchError("lan_state_unusable", std::string("cannot write ") + path.string() + ": " + e.what());
    }
}

std::string formatUtc(std::chrono::system_clock::time_point time) {
    using namespace std::chrono;
    const auto seconds = floor<std::chrono::seconds>(time);
    const auto days = floor<std::chrono::days>(seconds);
    const year_month_day date{days};
    const hh_mm_ss<std::chrono::seconds> clock{seconds - days};
    char text[32];
    std::snprintf(text, sizeof text, "%04d-%02u-%02uT%02d:%02d:%02dZ", static_cast<int>(date.year()),
                  static_cast<unsigned>(date.month()), static_cast<unsigned>(date.day()),
                  static_cast<int>(clock.hours().count()), static_cast<int>(clock.minutes().count()),
                  static_cast<int>(clock.seconds().count()));
    return text;
}

std::optional<std::chrono::system_clock::time_point> parseUtc(std::string_view text) {
    using namespace std::chrono;
    if (text.size() != 20 || text[4] != '-' || text[7] != '-' || text[10] != 'T' || text[13] != ':' ||
        text[16] != ':' || text[19] != 'Z') {
        return std::nullopt;
    }
    const auto number = [&](std::size_t at, std::size_t length) -> std::optional<int> {
        int value = 0;
        for (std::size_t i = at; i < at + length; ++i) {
            if (text[i] < '0' || text[i] > '9') {
                return std::nullopt;
            }
            value = value * 10 + (text[i] - '0');
        }
        return value;
    };
    const auto y = number(0, 4);
    const auto mo = number(5, 2);
    const auto d = number(8, 2);
    const auto h = number(11, 2);
    const auto mi = number(14, 2);
    const auto s = number(17, 2);
    if (!y || !mo || !d || !h || !mi || !s || *h > 23 || *mi > 59 || *s > 59) {
        return std::nullopt;
    }
    const year_month_day date{year{*y}, month{static_cast<unsigned>(*mo)}, day{static_cast<unsigned>(*d)}};
    if (!date.ok()) {
        return std::nullopt;
    }
    return sys_days{date} + hours{*h} + minutes{*mi} + seconds{*s};
}

}  // namespace detail

}  // namespace siann::protocol
