// LAN mode's certificate and state directory (m7-lan-mode;
// docs/schemas/protocol-lan-v0.md, Certificate): made at run time in a
// temporary directory, never committed, never added to a trust store.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <random>
#include <string>
#include <vector>

#include <mbedtls/x509_crt.h>
#include <psa/crypto.h>

#include "siann/hash/sha256.hpp"
#include "siann/protocol/lan.hpp"

#ifndef _WIN32
#include <sys/stat.h>
#endif

namespace fs = std::filesystem;
using namespace siann::protocol;
using namespace std::chrono_literals;

namespace {

class StateDir {
public:
    StateDir() {
        std::random_device rd;
        root_ = fs::temp_directory_path() / ("siann-lan-cert-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        fs::create_directories(root_);
    }
    ~StateDir() {
        std::error_code ec;
        fs::remove_all(root_, ec);
    }
    fs::path path() const { return root_ / "lan"; }

private:
    fs::path root_;
};

// 2026-12-01T00:00:00Z.
std::chrono::system_clock::time_point december() {
    return std::chrono::sys_days{std::chrono::year{2026} / 12 / 1};
}

struct Parsed {
    Parsed(const std::string& pem) {
        mbedtls_x509_crt_init(&crt);
        ok = mbedtls_x509_crt_parse(&crt, reinterpret_cast<const unsigned char*>(pem.c_str()), pem.size() + 1) == 0;
    }
    ~Parsed() { mbedtls_x509_crt_free(&crt); }
    mbedtls_x509_crt crt;
    bool ok = false;
};

std::chrono::sys_days dayOf(const mbedtls_x509_time& time) {
    return std::chrono::sys_days{std::chrono::year{time.year} / static_cast<unsigned>(time.mon) /
                                 static_cast<unsigned>(time.day)};
}

std::string readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(in), {});
}

}  // namespace

TEST_CASE("lanNames: the host name, host.local and the non-loopback addresses", "[lan][certificate]") {
    const LanNames names = lanNames("Studio-PC", {"192.168.1.20", "127.0.0.1", "fe80::1", "192.168.1.20"}, false);
    CHECK(names.dnsNames == std::vector<std::string>{"studio-pc", "studio-pc.local"});
    CHECK(names.ipAddresses == std::vector<std::string>{"192.168.1.20", "fe80::1"});
    // A name that ends in .local gets no second .local.
    CHECK(lanNames("mac.local", {}, false).dnsNames == std::vector<std::string>{"mac.local"});
    // A loopback --lan-host: host-name origins only.
    CHECK(lanNames("studio-pc", {"127.0.0.1"}, true).ipAddresses.empty());
    CHECK(lanOrigins(LanNames{{"studio-pc"}, {"192.168.1.20", "fe80::1"}}, 8443) ==
          std::vector<std::string>{"https://studio-pc:8443", "https://192.168.1.20:8443", "https://[fe80::1]:8443"});
}

TEST_CASE("the certificate is ECDSA P-256 with the SANs, valid 397 days", "[lan][certificate]") {
    StateDir state;
    prepareLanStateDir(state.path());
    const LanNames names{{"studio-pc", "studio-pc.local"}, {"192.168.1.20"}};
    const LanCertificate certificate = loadOrCreateLanCertificate(state.path(), names, december());
    CHECK(certificate.generated);
    Parsed parsed(certificate.certificatePem);
    REQUIRE(parsed.ok);
    CHECK(mbedtls_pk_get_key_type(&parsed.crt.pk) == PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_SECP_R1));
    CHECK(mbedtls_pk_get_bitlen(&parsed.crt.pk) == 256);
    CHECK(dayOf(parsed.crt.valid_to) - dayOf(parsed.crt.valid_from) == std::chrono::days{397});
    CHECK(certificate.notAfter == december() + kLanCertificateValidity);
    // The SANs, as read back from the certificate.
    std::vector<std::string> dns = certificate.names.dnsNames;
    std::vector<std::string> ips = certificate.names.ipAddresses;
    std::sort(dns.begin(), dns.end());
    CHECK(dns == names.dnsNames);
    CHECK(ips == names.ipAddresses);
    // The fingerprint is the SHA-256 of the DER encoding.
    const std::string_view der(reinterpret_cast<const char*>(parsed.crt.raw.p), parsed.crt.raw.len);
    CHECK(certificate.fingerprint == siann::hash::formatHash(siann::hash::sha256(der)));
    CHECK(certificate.fingerprint.rfind("sha256:", 0) == 0);
    CHECK(fs::exists(state.path() / "cert.pem"));
    CHECK(fs::exists(state.path() / "key.pem"));
    CHECK(certificate.privateKeyPem.find("PRIVATE KEY") != std::string::npos);
}

TEST_CASE("a second start reuses the certificate", "[lan][certificate]") {
    StateDir state;
    prepareLanStateDir(state.path());
    const LanNames names{{"studio-pc"}, {}};
    const LanCertificate first = loadOrCreateLanCertificate(state.path(), names, december());
    const LanCertificate second = loadOrCreateLanCertificate(state.path(), names, december() + 24h * 300);
    CHECK_FALSE(second.generated);
    CHECK(second.fingerprint == first.fingerprint);
    CHECK(second.certificatePem == first.certificatePem);
}

TEST_CASE("the certificate is replaced with under 30 days left and when the names change", "[lan][certificate]") {
    StateDir state;
    prepareLanStateDir(state.path());
    const LanNames names{{"studio-pc"}, {"192.168.1.20"}};
    const LanCertificate first = loadOrCreateLanCertificate(state.path(), names, december());
    // 368 days on: 29 days left.
    const LanCertificate renewed = loadOrCreateLanCertificate(state.path(), names, december() + 24h * 368);
    CHECK(renewed.generated);
    CHECK(renewed.fingerprint != first.fingerprint);
    // A new address.
    const LanNames moved{{"studio-pc"}, {"192.168.1.30"}};
    const LanCertificate changed = loadOrCreateLanCertificate(state.path(), moved, december() + 24h * 368);
    CHECK(changed.generated);
    CHECK(changed.names.ipAddresses == moved.ipAddresses);
    CHECK(readFile(state.path() / "cert.pem") == changed.certificatePem);
}

#ifndef _WIN32
TEST_CASE("POSIX: the key is mode 0600 and a readable state directory is lan_state_insecure", "[lan][certificate]") {
    StateDir state;
    prepareLanStateDir(state.path());
    loadOrCreateLanCertificate(state.path(), LanNames{{"studio-pc"}, {}}, december());
    struct stat info {};
    REQUIRE(::stat((state.path() / "key.pem").c_str(), &info) == 0);
    CHECK((info.st_mode & 0777) == 0600);
    REQUIRE(::stat(state.path().c_str(), &info) == 0);
    CHECK((info.st_mode & 0077) == 0);

    ::chmod(state.path().c_str(), 0755);
    try {
        prepareLanStateDir(state.path());
        FAIL("a group-readable state directory was accepted");
    } catch (const LanLaunchError& error) {
        CHECK(error.code() == "lan_state_insecure");
    }
    ::chmod(state.path().c_str(), 0700);
    ::chmod((state.path() / "key.pem").c_str(), 0644);
    try {
        prepareLanStateDir(state.path());
        FAIL("a readable key was accepted");
    } catch (const LanLaunchError& error) {
        CHECK(error.code() == "lan_state_insecure");
    }
}
#endif

TEST_CASE("a state directory that cannot be written is lan_state_unusable", "[lan][certificate]") {
    StateDir state;
    fs::create_directories(state.path().parent_path());
    // A file where the directory should be.
    std::ofstream(state.path()) << "not a directory";
    try {
        prepareLanStateDir(state.path());
        FAIL("a file was accepted as the state directory");
    } catch (const LanLaunchError& error) {
        CHECK(error.code() == "lan_state_unusable");
    }
}
