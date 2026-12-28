// The LAN listener's self-signed certificate (docs/schemas/protocol-lan-v0.md,
// The LAN listener; ADR-0020, decision 4): an ECDSA P-256 key made through PSA,
// the certificate written by Mbed TLS's x509write, both kept in the state
// directory and read back on the next start.

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <memory>
#include <string>
#include <system_error>
#include <vector>

#include <mbedtls/oid.h>
#include <mbedtls/pk.h>
#include <mbedtls/x509.h>
#include <mbedtls/x509_crt.h>
#include <psa/crypto.h>

#include "lan_internal.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/protocol/lan.hpp"
#include "tls.hpp"

namespace siann::protocol {

namespace {

namespace fs = std::filesystem;

[[noreturn]] void fail(const std::string& what, int code) {
    throw LanLaunchError("lan_state_unusable", what + " (Mbed TLS " + std::to_string(code) + ")");
}

struct Crt {
    mbedtls_x509_crt crt;
    Crt() { mbedtls_x509_crt_init(&crt); }
    ~Crt() { mbedtls_x509_crt_free(&crt); }
    Crt(const Crt&) = delete;
    Crt& operator=(const Crt&) = delete;
};

struct Pk {
    mbedtls_pk_context pk;
    Pk() { mbedtls_pk_init(&pk); }
    ~Pk() { mbedtls_pk_free(&pk); }
    Pk(const Pk&) = delete;
    Pk& operator=(const Pk&) = delete;
};

struct Writer {
    mbedtls_x509write_cert crt;
    Writer() { mbedtls_x509write_crt_init(&crt); }
    ~Writer() { mbedtls_x509write_crt_free(&crt); }
    Writer(const Writer&) = delete;
    Writer& operator=(const Writer&) = delete;
};

std::chrono::system_clock::time_point timeOf(const mbedtls_x509_time& t) {
    using namespace std::chrono;
    const year_month_day date{year{t.year}, month{static_cast<unsigned>(t.mon)}, day{static_cast<unsigned>(t.day)}};
    return sys_days{date} + hours{t.hour} + minutes{t.min} + seconds{t.sec};
}

// "YYYYMMDDHHMMSS", the form x509write takes.
std::string x509Time(std::chrono::system_clock::time_point time) {
    const std::string utc = detail::formatUtc(time);  // YYYY-MM-DDTHH:MM:SSZ
    return utc.substr(0, 4) + utc.substr(5, 2) + utc.substr(8, 2) + utc.substr(11, 2) + utc.substr(14, 2) +
           utc.substr(17, 2);
}

std::string ipText(const unsigned char* bytes, std::size_t length) {
    char text[64] = {};
    if (length == 4) {
        std::snprintf(text, sizeof text, "%u.%u.%u.%u", bytes[0], bytes[1], bytes[2], bytes[3]);
        return text;
    }
    // IPv6: eight groups, the longest run of zero groups as "::" (RFC 5952).
    std::array<unsigned, 8> groups{};
    for (std::size_t i = 0; i < 8; ++i) {
        groups[i] = (static_cast<unsigned>(bytes[2 * i]) << 8) | bytes[2 * i + 1];
    }
    int bestStart = -1;
    int bestLength = 0;
    for (int i = 0; i < 8;) {
        if (groups[static_cast<std::size_t>(i)] != 0) {
            ++i;
            continue;
        }
        int j = i;
        while (j < 8 && groups[static_cast<std::size_t>(j)] == 0) {
            ++j;
        }
        if (j - i > bestLength && j - i > 1) {
            bestStart = i;
            bestLength = j - i;
        }
        i = j;
    }
    std::string out;
    for (int i = 0; i < 8; ++i) {
        if (i == bestStart) {
            out += "::";
            i += bestLength - 1;
            continue;
        }
        if (!out.empty() && out.back() != ':') {
            out += ':';
        }
        char group[8];
        std::snprintf(group, sizeof group, "%x", groups[static_cast<std::size_t>(i)]);
        out += group;
    }
    return out;
}

// The names a stored certificate carries.
LanNames namesOf(const mbedtls_x509_crt& crt) {
    LanNames names;
    for (const mbedtls_x509_sequence* entry = &crt.subject_alt_names; entry != nullptr; entry = entry->next) {
        if (entry->buf.p == nullptr) {
            continue;
        }
        mbedtls_x509_subject_alternative_name san;
        std::memset(&san, 0, sizeof san);
        if (mbedtls_x509_parse_subject_alt_name(&entry->buf, &san) != 0) {
            continue;
        }
        const auto& raw = san.san.unstructured_name;
        if (san.type == MBEDTLS_X509_SAN_DNS_NAME) {
            names.dnsNames.emplace_back(reinterpret_cast<const char*>(raw.p), raw.len);
        } else if (san.type == MBEDTLS_X509_SAN_IP_ADDRESS && (raw.len == 4 || raw.len == 16)) {
            names.ipAddresses.push_back(ipText(raw.p, raw.len));
        }
        mbedtls_x509_free_subject_alt_name(&san);
    }
    return names;
}

std::string fingerprintOf(const mbedtls_x509_crt& crt) {
    return hash::formatHash(hash::sha256(std::span<const std::uint8_t>(crt.raw.p, crt.raw.len)));
}

// Reads the stored pair; nullopt when either file is absent.
std::optional<LanCertificate> readStored(const fs::path& stateDir) {
    const fs::path certFile = stateDir / std::string(detail::kCertificateFile);
    const fs::path keyFile = stateDir / std::string(detail::kKeyFile);
    std::error_code ec;
    if (!fs::exists(certFile, ec) || !fs::exists(keyFile, ec)) {
        return std::nullopt;
    }
    LanCertificate out;
    try {
        out.certificatePem = io::readFile(certFile);
        out.privateKeyPem = io::readFile(keyFile);
    } catch (const io::IoError& e) {
        throw LanLaunchError("lan_state_unusable", e.what());
    }
    Crt crt;
    // The PEM parser wants the terminating NUL counted.
    int status = mbedtls_x509_crt_parse(&crt.crt, reinterpret_cast<const unsigned char*>(out.certificatePem.c_str()),
                                        out.certificatePem.size() + 1);
    if (status != 0) {
        fail("the stored LAN certificate " + certFile.string() + " does not parse", status);
    }
    Pk key;
    status = mbedtls_pk_parse_key(&key.pk, reinterpret_cast<const unsigned char*>(out.privateKeyPem.c_str()),
                                  out.privateKeyPem.size() + 1, nullptr, 0);
    if (status != 0) {
        fail("the stored LAN key " + keyFile.string() + " does not parse", status);
    }
    out.fingerprint = fingerprintOf(crt.crt);
    out.names = namesOf(crt.crt);
    out.notAfter = timeOf(crt.crt.valid_to);
    return out;
}

LanCertificate generate(const fs::path& stateDir, const LanNames& names, std::chrono::system_clock::time_point now) {
    detail::initTls();
    psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attributes, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_SECP_R1));
    psa_set_key_bits(&attributes, 256);
    psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_SIGN_HASH | PSA_KEY_USAGE_EXPORT);
    psa_set_key_algorithm(&attributes, PSA_ALG_ECDSA(PSA_ALG_SHA_256));
    mbedtls_svc_key_id_t keyId = MBEDTLS_SVC_KEY_ID_INIT;
    psa_status_t made = psa_generate_key(&attributes, &keyId);
    psa_reset_key_attributes(&attributes);
    if (made != PSA_SUCCESS) {
        fail("cannot make the LAN key", static_cast<int>(made));
    }
    Pk key;
    const int copied = mbedtls_pk_copy_from_psa(keyId, &key.pk);
    psa_destroy_key(keyId);
    if (copied != 0) {
        fail("cannot use the LAN key", copied);
    }

    Writer writer;
    mbedtls_x509write_crt_set_version(&writer.crt, MBEDTLS_X509_CRT_VERSION_3);
    mbedtls_x509write_crt_set_md_alg(&writer.crt, MBEDTLS_MD_SHA256);
    mbedtls_x509write_crt_set_subject_key(&writer.crt, &key.pk);
    mbedtls_x509write_crt_set_issuer_key(&writer.crt, &key.pk);
    const std::string subject =
        "CN=" + (names.dnsNames.empty() ? std::string("siann-engine") : names.dnsNames.front()) + ",O=SIANN";
    int status = mbedtls_x509write_crt_set_subject_name(&writer.crt, subject.c_str());
    if (status == 0) {
        status = mbedtls_x509write_crt_set_issuer_name(&writer.crt, subject.c_str());
    }
    // A positive 16-byte serial, random so a replacement is a new certificate.
    std::array<std::uint8_t, 16> serial{};
    psaRandomSource()(serial.data(), serial.size());
    serial[0] = static_cast<std::uint8_t>((serial[0] & 0x7F) | 0x01);
    if (status == 0) {
        status = mbedtls_x509write_crt_set_serial_raw(&writer.crt, serial.data(), serial.size());
    }
    const auto notBefore = std::chrono::floor<std::chrono::seconds>(now);
    const auto notAfter = notBefore + kLanCertificateValidity;
    if (status == 0) {
        status = mbedtls_x509write_crt_set_validity(&writer.crt, x509Time(notBefore).c_str(), x509Time(notAfter).c_str());
    }
    if (status == 0) {
        status = mbedtls_x509write_crt_set_basic_constraints(&writer.crt, 0, -1);
    }
    if (status == 0) {
        status = mbedtls_x509write_crt_set_key_usage(&writer.crt, MBEDTLS_X509_KU_DIGITAL_SIGNATURE);
    }
    mbedtls_asn1_sequence serverAuth;
    std::memset(&serverAuth, 0, sizeof serverAuth);
    serverAuth.buf.tag = MBEDTLS_ASN1_OID;
    serverAuth.buf.p = reinterpret_cast<unsigned char*>(const_cast<char*>(MBEDTLS_OID_SERVER_AUTH));
    serverAuth.buf.len = MBEDTLS_OID_SIZE(MBEDTLS_OID_SERVER_AUTH);
    if (status == 0) {
        status = mbedtls_x509write_crt_set_ext_key_usage(&writer.crt, &serverAuth);
    }
    // Subject alternative names: the DNS names, then the addresses.
    std::vector<mbedtls_x509_san_list> sans(names.dnsNames.size() + names.ipAddresses.size());
    std::vector<std::array<unsigned char, 16>> ipBytes(names.ipAddresses.size());
    std::size_t at = 0;
    for (const std::string& name : names.dnsNames) {
        auto& node = sans[at++].node;
        std::memset(&node, 0, sizeof node);
        node.type = MBEDTLS_X509_SAN_DNS_NAME;
        node.san.unstructured_name.p = reinterpret_cast<unsigned char*>(const_cast<char*>(name.data()));
        node.san.unstructured_name.len = name.size();
    }
    for (std::size_t i = 0; i < names.ipAddresses.size(); ++i) {
        const std::size_t length = mbedtls_x509_crt_parse_cn_inet_pton(names.ipAddresses[i].c_str(), ipBytes[i].data());
        if (length == 0) {
            throw LanLaunchError("lan_state_unusable", "not an IP address: " + names.ipAddresses[i]);
        }
        auto& node = sans[at++].node;
        std::memset(&node, 0, sizeof node);
        node.type = MBEDTLS_X509_SAN_IP_ADDRESS;
        node.san.unstructured_name.p = ipBytes[i].data();
        node.san.unstructured_name.len = length;
    }
    for (std::size_t i = 0; i < sans.size(); ++i) {
        sans[i].next = i + 1 < sans.size() ? &sans[i + 1] : nullptr;
    }
    if (status == 0 && !sans.empty()) {
        status = mbedtls_x509write_crt_set_subject_alternative_name(&writer.crt, sans.data());
    }
    if (status != 0) {
        fail("cannot describe the LAN certificate", status);
    }
    std::vector<unsigned char> buffer(8192);
    status = mbedtls_x509write_crt_pem(&writer.crt, buffer.data(), buffer.size());
    if (status != 0) {
        fail("cannot write the LAN certificate", status);
    }
    LanCertificate out;
    out.certificatePem = reinterpret_cast<const char*>(buffer.data());
    std::fill(buffer.begin(), buffer.end(), 0);
    status = mbedtls_pk_write_key_pem(&key.pk, buffer.data(), buffer.size());
    if (status != 0) {
        fail("cannot write the LAN key", status);
    }
    out.privateKeyPem = reinterpret_cast<const char*>(buffer.data());
    std::fill(buffer.begin(), buffer.end(), 0);

    // The key first: a certificate without its key is never left behind.
    detail::writePrivateFile(stateDir / std::string(detail::kKeyFile), out.privateKeyPem);
    detail::writePrivateFile(stateDir / std::string(detail::kCertificateFile), out.certificatePem);

    Crt parsed;
    status = mbedtls_x509_crt_parse(&parsed.crt, reinterpret_cast<const unsigned char*>(out.certificatePem.c_str()),
                                    out.certificatePem.size() + 1);
    if (status != 0) {
        fail("the new LAN certificate does not parse", status);
    }
    out.fingerprint = fingerprintOf(parsed.crt);
    out.names = namesOf(parsed.crt);
    out.notAfter = timeOf(parsed.crt.valid_to);
    out.generated = true;
    return out;
}

}  // namespace

LanCertificate loadOrCreateLanCertificate(const std::filesystem::path& stateDir, const LanNames& names,
                                          std::chrono::system_clock::time_point now) {
    detail::initTls();
    if (std::optional<LanCertificate> stored = readStored(stateDir)) {
        const bool fresh = stored->notAfter - now >= kLanCertificateRenewal;
        // The writer's order of the names is its own: compare them as sets.
        const auto sorted = [](LanNames given) {
            std::sort(given.dnsNames.begin(), given.dnsNames.end());
            std::sort(given.ipAddresses.begin(), given.ipAddresses.end());
            return given;
        };
        if (fresh && sorted(stored->names) == sorted(names)) {
            return *stored;
        }
    }
    return generate(stateDir, names, now);
}

}  // namespace siann::protocol
