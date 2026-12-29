// The served UI (docs/schemas/protocol-lan-v0.md, Served UI): GET and HEAD of the
// files of --ui-dir, plain path segments only, a fixed table of content types,
// no listing, and nothing outside the directory, links followed.

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <string>
#include <system_error>

#include "lan_internal.hpp"
#include "siann/io/durable_file.hpp"

namespace siann::protocol::detail {

namespace {

namespace fs = std::filesystem;

int hexDigit(char c) {
    if (c >= '0' && c <= '9') {
        return c - '0';
    }
    if (c >= 'a' && c <= 'f') {
        return c - 'a' + 10;
    }
    if (c >= 'A' && c <= 'F') {
        return c - 'A' + 10;
    }
    return -1;
}

HttpResponse notFound() {
    return HttpResponse{404, "application/json",
                        R"({"error":{"code":"not_found","message":"no route for this method and path"},"ok":false})", {}};
}

// The path is inside the directory: its components start with the directory's.
bool inside(const fs::path& root, const fs::path& candidate) {
    auto r = root.begin();
    auto c = candidate.begin();
    for (; r != root.end(); ++r, ++c) {
        if (c == candidate.end() || *r != *c) {
            return false;
        }
    }
    return true;
}

}  // namespace

std::optional<std::string> staticRelativePath(std::string_view rawPath) {
    if (rawPath.empty() || rawPath.front() != '/') {
        return std::nullopt;
    }
    if (rawPath == "/") {
        return std::string("index.html");
    }
    // Percent-decoded once; an encoded separator is refused before decoding.
    std::string decoded;
    for (std::size_t i = 1; i < rawPath.size(); ++i) {
        const char c = rawPath[i];
        if (c == '%') {
            if (i + 2 >= rawPath.size()) {
                return std::nullopt;
            }
            const int high = hexDigit(rawPath[i + 1]);
            const int low = hexDigit(rawPath[i + 2]);
            if (high < 0 || low < 0) {
                return std::nullopt;
            }
            const char byte = static_cast<char>(high * 16 + low);
            if (byte == '/' || byte == '\\') {
                return std::nullopt;
            }
            decoded.push_back(byte);
            i += 2;
            continue;
        }
        decoded.push_back(c);
    }
    std::size_t start = 0;
    while (true) {
        const std::size_t slash = decoded.find('/', start);
        const std::string_view segment =
            std::string_view(decoded).substr(start, slash == std::string::npos ? std::string::npos : slash - start);
        if (segment.empty() || segment == "." || segment == "..") {
            return std::nullopt;
        }
        for (const char c : segment) {
            if (c == '\0' || c == '\\' || c == ':' || static_cast<unsigned char>(c) < 0x20) {
                return std::nullopt;
            }
        }
        if (slash == std::string::npos) {
            break;
        }
        start = slash + 1;
    }
    return decoded;
}

std::optional<std::string_view> staticContentType(std::string_view extension) {
    const std::string ext = lowercase(extension);
    if (ext == ".html") return "text/html; charset=utf-8";
    if (ext == ".js") return "text/javascript; charset=utf-8";
    if (ext == ".css") return "text/css; charset=utf-8";
    if (ext == ".json") return "application/json";
    if (ext == ".woff2") return "font/woff2";
    if (ext == ".png") return "image/png";
    if (ext == ".svg") return "image/svg+xml";
    if (ext == ".ico") return "image/x-icon";
    if (ext == ".map") return "application/json";
    return std::nullopt;
}

Headers lanSecurityHeaders(std::string_view host) {
    return Headers{
        {"X-Content-Type-Options", "nosniff"},
        {"Referrer-Policy", "no-referrer"},
        {"Cache-Control", "no-cache"},
        {"Content-Security-Policy",
         "default-src 'self'; script-src 'self'; connect-src 'self'" +
             (host.empty() ? std::string() : " wss://" + std::string(host)) +
             "; style-src 'self' 'unsafe-inline'; font-src 'self'; worker-src 'self'; frame-ancestors 'none'; "
             "base-uri 'none'; form-action 'none'"},
    };
}

HttpResponse serveStatic(const std::optional<std::filesystem::path>& uiDir, const HttpRequest& request) {
    if (!uiDir) {
        return notFound();
    }
    const std::optional<std::string> relative = staticRelativePath(request.path);
    if (!relative) {
        return notFound();
    }
    std::error_code ec;
    const fs::path root = fs::weakly_canonical(*uiDir, ec);
    if (ec) {
        return notFound();
    }
    const fs::path named = root / fs::path(std::u8string(relative->begin(), relative->end()));
    const std::optional<std::string_view> type = staticContentType(named.extension().string());
    if (!type) {
        return notFound();
    }
    // Links followed: the target must be a regular file inside the directory.
    const fs::path target = fs::canonical(named, ec);
    if (ec || !inside(root, target) || !fs::is_regular_file(target, ec)) {
        return notFound();
    }
    if (request.method != "GET" && request.method != "HEAD") {
        return HttpResponse{405, "application/json",
                            R"({"error":{"code":"method_not_allowed","message":"GET and HEAD only"},"ok":false})",
                            {{"Allow", "GET, HEAD"}}};
    }
    std::string body;
    try {
        body = io::readFile(target);
    } catch (const io::IoError&) {
        return notFound();
    }
    if (request.method == "HEAD") {
        body.clear();
    }
    return HttpResponse{200, std::string(*type), std::move(body), {}};
}

}  // namespace siann::protocol::detail
