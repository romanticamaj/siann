// The served UI (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Served UI): a
// temporary directory as --ui-dir behind the fake LAN transport, the path
// parser and the Host and Origin checks.

#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <string>

#include "lan_internal.hpp"
#include "support/lan_fixture.hpp"

namespace fs = std::filesystem;
using namespace siann::protocol;
using namespace siann::protocol::testing;

namespace {

struct UiDir {
    UiDir() {
        root = state.path().parent_path() / "ui";
        fs::create_directories(root / "assets");
        write("index.html", "<!doctype html><title>SIANN</title>");
        write("assets/app.js", "console.log(1)");
        write("assets/app.css", "body{}");
        write("assets/data.json", "{}");
        write("assets/font.woff2", "w");
        write("assets/logo.png", "p");
        write("assets/logo.svg", "<svg/>");
        write("favicon.ico", "i");
        write("assets/app.js.map", "{}");
        write("assets/notes.txt", "secret");
        outside = state.path().parent_path() / "outside.html";
        std::ofstream(outside) << "outside";
    }
    void write(const std::string& relative, const std::string& text) const {
        std::ofstream(root / relative, std::ios::binary) << text;
    }
    LanStateDir state;
    fs::path root;
    fs::path outside;
};

std::string header(const HttpResponse& response, const std::string& name) {
    auto it = response.headers.find(name);
    return it == response.headers.end() ? std::string() : it->second;
}

}  // namespace

TEST_CASE("the static path parser takes plain segments only", "[lan][static]") {
    CHECK(detail::staticRelativePath("/") == std::string("index.html"));
    CHECK(detail::staticRelativePath("/assets/app.js") == std::string("assets/app.js"));
    CHECK(detail::staticRelativePath("/assets/a%20b.js") == std::string("assets/a b.js"));
    for (const char* bad : {"", "assets", "/../x", "/assets/../index.html", "/a//b", "/a/./b", "/a%2fb", "/a%2Fb",
                            "/a%5cb", "/a\\b", "/a%00b", "/c:x", "/a%zz", "/a%2", "/assets/"}) {
        INFO(bad);
        CHECK_FALSE(detail::staticRelativePath(bad).has_value());
    }
    CHECK(detail::staticContentType(".html") == std::string_view("text/html; charset=utf-8"));
    CHECK_FALSE(detail::staticContentType(".txt").has_value());
}

TEST_CASE("GET / is index.html and each listed extension has its content type", "[lan][static]") {
    UiDir ui;
    LanFixture f(nullptr, ui.state.path(), false, ui.root);
    const HttpResponse index = f.lanHttp("GET", "/");
    CHECK(index.status == 200);
    CHECK(index.body == "<!doctype html><title>SIANN</title>");
    CHECK(index.contentType == "text/html; charset=utf-8");
    const std::pair<const char*, const char*> types[] = {
        {"/assets/app.js", "text/javascript; charset=utf-8"}, {"/assets/app.css", "text/css; charset=utf-8"},
        {"/assets/data.json", "application/json"},            {"/assets/font.woff2", "font/woff2"},
        {"/assets/logo.png", "image/png"},                     {"/assets/logo.svg", "image/svg+xml"},
        {"/favicon.ico", "image/x-icon"},                      {"/assets/app.js.map", "application/json"}};
    for (const auto& [path, type] : types) {
        INFO(path);
        const HttpResponse response = f.lanHttp("GET", path);
        CHECK(response.status == 200);
        CHECK(response.contentType == type);
    }
    // HEAD: the headers and no body.
    const HttpResponse head = f.lanHttp("HEAD", "/");
    CHECK(head.status == 200);
    CHECK(head.body.empty());
}

TEST_CASE("every LAN response carries the security headers", "[lan][static]") {
    UiDir ui;
    LanFixture f(nullptr, ui.state.path(), false, ui.root);
    for (const char* path : {"/", "/nope.js", "/v0/health", "/v0/pair"}) {
        INFO(path);
        const HttpResponse response = f.lanHttp("GET", path);
        CHECK(header(response, "X-Content-Type-Options") == "nosniff");
        CHECK(header(response, "Referrer-Policy") == "no-referrer");
        CHECK(header(response, "Cache-Control") == "no-cache");
        CHECK(header(response, "Content-Security-Policy") ==
              "default-src 'self'; script-src 'self'; connect-src 'self' wss://studio-pc:40443; style-src 'self' "
              "'unsafe-inline'; font-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; "
              "form-action 'none'");
    }
}

TEST_CASE("a bad path, an unlisted extension, a directory and a link out are 404; POST is 405", "[lan][static]") {
    UiDir ui;
    LanFixture f(nullptr, ui.state.path(), false, ui.root);
    for (const char* path : {"/../outside.html", "/assets/..%2f..%2foutside.html", "/assets%5capp.js",
                             "/assets/app.js%00", "/assets/notes.txt", "/assets", "/missing.html"}) {
        INFO(path);
        CHECK(f.lanHttp("GET", path).status == 404);
    }
    CHECK(f.lanHttp("POST", "/index.html").status == 405);
    CHECK(header(f.lanHttp("POST", "/index.html"), "Allow") == "GET, HEAD");

    std::error_code ec;
    fs::create_symlink(ui.outside, ui.root / "link.html", ec);
    if (ec) {
        // Windows without the symlink privilege (Developer Mode): test matrix 3.
        SKIP("the OS refused to create a symbolic link: " << ec.message());
    }
    CHECK(f.lanHttp("GET", "/link.html").status == 404);
}

TEST_CASE("without --ui-dir GET / is 404", "[lan][static]") {
    LanFixture f;
    CHECK(f.lanHttp("GET", "/").status == 404);
}

TEST_CASE("a Host that is not one of the origins is 421", "[lan][static]") {
    LanFixture f;
    for (const char* host : {"evil.example:40443", "studio-pc:8080", "127.0.0.1:40443", ""}) {
        INFO(host);
        HttpRequest request{"GET", "/", Headers{{"host", host}}, {}};
        CHECK(f.lanTransport.http(request).status == 421);
        const auto upgrade = f.lanTransport.connect(Headers{{"host", host}});
        CHECK_FALSE(upgrade.connection.has_value());
        CHECK(upgrade.rejection.status == 421);
    }
    HttpRequest none{"GET", "/", Headers{}, {}};
    CHECK(f.lanTransport.http(none).status == 421);
    // Case does not matter, and every origin's host is one.
    for (const char* host : {"STUDIO-PC:40443", "studio-pc.local:40443", "192.168.1.20:40443"}) {
        INFO(host);
        HttpRequest request{"GET", "/", Headers{{"host", host}}, {}};
        CHECK(f.lanTransport.http(request).status == 404);
    }
}

TEST_CASE("an Origin that is not one of the origins is 403 on a route and at an upgrade", "[lan][static]") {
    LanFixture f;
    const PairedClient client = f.pair(f.bootstrapCode());
    const Headers evil{{"origin", "https://evil.example"}, {"authorization", "Bearer " + client.token}};
    CHECK(f.lanHttp("GET", "/v0/health", {}, evil).status == 403);
    CHECK(f.lanHttp("POST", "/v0/pair", R"({"code":"0000-0000"})", Headers{{"origin", "siann://app"}}).status == 403);
    const auto rejected = f.lanTransport.connect(Headers{{"host", kLanHost}, {"origin", "https://evil.example"}});
    CHECK_FALSE(rejected.connection.has_value());
    CHECK(rejected.rejection.status == 403);
    // The listener's own origin is accepted.
    const Headers own{{"origin", kLanOrigin}, {"authorization", "Bearer " + client.token}};
    CHECK(f.lanHttp("GET", "/v0/health", {}, own).status == 200);
    CHECK(f.lanTransport.connect(Headers{{"host", kLanHost}, {"origin", kLanOrigin}}).connection.has_value());
}
