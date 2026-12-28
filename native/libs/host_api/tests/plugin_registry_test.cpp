#include <catch2/catch_test_macros.hpp>

#include <string>

#include "siann/host/plugin_registry.hpp"

// host::PluginRegistry (m5-plugin-registry; architecture spec, "siann-host-api",
// Protocol v0 item 21): installs keyed by {format, path}, approved by the user,
// resolved by {format, uid} with the slot's path as a hint.

using siann::host::ApproveOutcome;
using siann::host::PluginInstall;
using siann::host::PluginRegistry;

namespace {

constexpr const char* kUid = "org.siann.test-plugin";

// A registry with `count` probed installs of kUid at /p/<n>.clap, approved or not.
PluginRegistry probed(int count, bool approved) {
    PluginRegistry registry;
    for (int i = 0; i < count; ++i) {
        const std::string path = "/p/" + std::to_string(i) + ".clap";
        registry.addScanned("clap", path, std::to_string(i));
        REQUIRE(registry.setProbed("clap", path, kUid, "Test"));
        if (approved) {
            REQUIRE(registry.approve("clap", path, true) == ApproveOutcome::done);
        }
    }
    return registry;
}

}  // namespace

TEST_CASE("plugin registry: a scanned install keeps what is known of it", "[host][registry]") {
    PluginRegistry registry;
    const PluginInstall& first = registry.addScanned("clap", "/p/a.clap", "a");
    CHECK(first.format == "clap");
    CHECK(first.path == "/p/a.clap");
    CHECK_FALSE(first.uid.has_value());
    CHECK(first.name == "a");
    CHECK_FALSE(first.approved);
    REQUIRE(registry.setProbed("clap", "/p/a.clap", kUid, "Test"));
    REQUIRE(registry.approve("clap", "/p/a.clap", true) == ApproveOutcome::done);

    // The same {format, path} again (a second scan): uid, name and approval stay.
    const PluginInstall& again = registry.addScanned("clap", "/p/a.clap", "a");
    CHECK(again.uid == std::optional<std::string>{kUid});
    CHECK(again.name == "Test");
    CHECK(again.approved);
    CHECK(registry.installs().size() == 1);

    // Another format at the same path is another install.
    registry.addScanned("vst3", "/p/a.clap", "a");
    CHECK(registry.installs().size() == 2);
    CHECK_FALSE(registry.find("vst3", "/p/a.clap")->approved);
    CHECK(registry.find("clap", "/p/b.clap") == nullptr);
}

TEST_CASE("plugin registry: approving needs a probe result first", "[host][registry]") {
    PluginRegistry registry;
    registry.addScanned("clap", "/p/a.clap", "a");
    CHECK(registry.approve("clap", "/p/a.clap", true) == ApproveOutcome::not_probed);
    CHECK_FALSE(registry.find("clap", "/p/a.clap")->approved);
    // Unapproving needs none.
    CHECK(registry.approve("clap", "/p/a.clap", false) == ApproveOutcome::done);
    CHECK(registry.approve("clap", "/p/b.clap", true) == ApproveOutcome::not_registered);
    CHECK_FALSE(registry.setProbed("clap", "/p/b.clap", kUid, "Test"));

    REQUIRE(registry.setProbed("clap", "/p/a.clap", kUid, "Test"));
    CHECK(registry.approve("clap", "/p/a.clap", true) == ApproveOutcome::done);
    CHECK(registry.find("clap", "/p/a.clap")->approved);
}

TEST_CASE("plugin registry: restore merges a kept entry onto a scanned path only", "[host][registry]") {
    PluginRegistry registry;
    registry.addScanned("clap", "/p/a.clap", "a");
    CHECK(registry.restore(PluginInstall{"clap", "/p/a.clap", kUid, "Test", true}));
    CHECK(registry.find("clap", "/p/a.clap")->approved);
    CHECK(registry.find("clap", "/p/a.clap")->uid == std::optional<std::string>{kUid});
    // An approval for a path nothing scanned adds nothing.
    CHECK_FALSE(registry.restore(PluginInstall{"clap", "/elsewhere/x.clap", kUid, "Test", true}));
    CHECK(registry.installs().size() == 1);
}

TEST_CASE("plugin registry: resolve by uid with the path as a hint", "[host][registry]") {
    SECTION("no install") {
        const auto resolved = PluginRegistry{}.resolve("clap", kUid, "");
        CHECK_FALSE(resolved.install.has_value());
        CHECK(resolved.code == "plugin_not_registered");
        CHECK_FALSE(resolved.message.empty());
    }
    SECTION("one approved install, whatever the hint") {
        const PluginRegistry registry = probed(1, true);
        for (const char* hint : {"", "/p/0.clap", "/elsewhere/copy.clap"}) {
            const auto resolved = registry.resolve("clap", kUid, hint);
            REQUIRE(resolved.install.has_value());
            CHECK(resolved.install->path == "/p/0.clap");
        }
        CHECK(registry.resolve("vst3", kUid, "").code == "plugin_not_registered");
        CHECK(registry.resolve("clap", "org.example.other", "").code == "plugin_not_registered");
    }
    SECTION("two approved installs: the hint chooses") {
        const PluginRegistry registry = probed(2, true);
        const auto chosen = registry.resolve("clap", kUid, "/p/1.clap");
        REQUIRE(chosen.install.has_value());
        CHECK(chosen.install->path == "/p/1.clap");
        // Separators and dot segments do not make another path.
        const auto spelled = registry.resolve("clap", kUid, "/p/./x/../1.clap");
        REQUIRE(spelled.install.has_value());
        CHECK(spelled.install->path == "/p/1.clap");
        for (const char* hint : {"", "/elsewhere/copy.clap"}) {
            const auto ambiguous = registry.resolve("clap", kUid, hint);
            CHECK_FALSE(ambiguous.install.has_value());
            CHECK(ambiguous.code == "plugin_not_registered");
            CHECK(ambiguous.message.find("ambiguous") != std::string::npos);
        }
    }
    SECTION("an install never resolves while it is not approved") {
        PluginRegistry registry = probed(1, true);
        REQUIRE(registry.approve("clap", "/p/0.clap", false) == ApproveOutcome::done);
        const auto resolved = registry.resolve("clap", kUid, "/p/0.clap");
        CHECK_FALSE(resolved.install.has_value());
        CHECK(resolved.code == "plugin_not_approved");
        // An unprobed install at the hint is not approved either.
        PluginRegistry scanned;
        scanned.addScanned("clap", "/p/0.clap", "0");
        CHECK(scanned.resolve("clap", kUid, "/p/0.clap").code == "plugin_not_approved");
        CHECK(scanned.resolve("clap", kUid, "").code == "plugin_not_registered");
    }
    SECTION("the hint's reason is in the message") {
        const PluginRegistry registry;
        CHECK(registry.resolve("clap", kUid, "/elsewhere/copy.clap").message.find("unregistered_path") !=
              std::string::npos);
        const auto refused = registry.resolve("clap", kUid, "//server/share/x.clap", "unc_path");
        CHECK(refused.code == "plugin_not_registered");
        CHECK(refused.message.find("unc_path") != std::string::npos);
        // A refused hint never chooses, even when it is a registered path.
        const PluginRegistry two = probed(2, true);
        const auto ignored = two.resolve("clap", kUid, "/p/1.clap", "inside_bundle");
        CHECK_FALSE(ignored.install.has_value());
        CHECK(ignored.message.find("inside_bundle") != std::string::npos);
    }
}

// m7-headless-host (spec, M7 amendment 6): an LV2 path is a bundle, and a bundle of
// several plugins is the rule, so an LV2 install is {path, plugin URI}.
TEST_CASE("plugin registry: each plugin of an LV2 bundle is an install of its own", "[host][registry][lv2]") {
    const std::string bundle = "/usr/lib/lv2/many.lv2";
    const std::string amp = "urn:example:amp";
    const std::string delay = "urn:example:delay";
    PluginRegistry registry;
    CHECK(PluginRegistry::keyedByUid("lv2"));
    CHECK_FALSE(PluginRegistry::keyedByUid("clap"));
    CHECK_FALSE(PluginRegistry::keyedByUid("vst3"));
    CHECK_FALSE(PluginRegistry::keyedByUid("au"));

    // The scan knows each URI from the Turtle: two installs at one path.
    const PluginInstall& first = registry.addScanned("lv2", bundle, "Amp", amp);
    CHECK(first.uid == std::optional<std::string>{amp});
    CHECK_FALSE(first.approved);
    registry.addScanned("lv2", bundle, "Delay", delay);
    registry.addScanned("lv2", bundle, "Amp", amp);  // a second scan adds nothing
    REQUIRE(registry.installs().size() == 2);
    CHECK(registry.installsAt("lv2", bundle).size() == 2);
    CHECK(registry.installsAt("lv2", "/usr/lib/lv2/./x/../many.lv2").size() == 2);
    CHECK(registry.installsAt("clap", bundle).empty());

    // The uid names one; the path alone names none of several.
    REQUIRE(registry.find("lv2", bundle, amp) != nullptr);
    CHECK(registry.find("lv2", bundle, amp)->name == "Amp");
    CHECK(registry.find("lv2", bundle, delay)->name == "Delay");
    CHECK(registry.find("lv2", bundle, "urn:example:other") == nullptr);
    CHECK(registry.find("lv2", bundle) == nullptr);
    CHECK(registry.approve("lv2", bundle, true) == ApproveOutcome::not_registered);

    // Approved one by one, each leaving the other as it was.
    CHECK(registry.approve("lv2", bundle, true, amp) == ApproveOutcome::done);
    CHECK(registry.find("lv2", bundle, amp)->approved);
    CHECK_FALSE(registry.find("lv2", bundle, delay)->approved);
    CHECK(registry.approve("lv2", bundle, true, delay) == ApproveOutcome::done);
    CHECK(registry.find("lv2", bundle, amp)->approved);
    CHECK(registry.find("lv2", bundle, delay)->approved);
    // A probe of one is that install's: it withdraws nothing from the other.
    CHECK(registry.setProbed("lv2", bundle, delay, "Delay 2"));
    CHECK(registry.find("lv2", bundle, amp)->approved);
    CHECK(registry.find("lv2", bundle, delay)->approved);
    CHECK(registry.find("lv2", bundle, delay)->name == "Delay 2");
    CHECK_FALSE(registry.setProbed("lv2", bundle, "urn:example:other", "Other"));
    CHECK(registry.installs().size() == 2);

    // Both resolve, each to itself, with or without the bundle as the hint.
    for (const std::string& uid : {amp, delay}) {
        for (const char* hint : {"", "/usr/lib/lv2/many.lv2"}) {
            const auto resolved = registry.resolve("lv2", uid, hint);
            REQUIRE(resolved.install.has_value());
            CHECK(resolved.install->uid == std::optional<std::string>{uid});
            CHECK(resolved.install->path == bundle);
        }
    }
    CHECK(registry.approve("lv2", bundle, false, amp) == ApproveOutcome::done);
    CHECK(registry.resolve("lv2", amp, bundle).code == "plugin_not_approved");
    CHECK(registry.resolve("lv2", delay, bundle).install.has_value());
    // A plugin the bundle does not hold: the path is registered, the plugin is not.
    const auto other = registry.resolve("lv2", "urn:example:other", bundle);
    CHECK(other.code == "plugin_not_registered");
    CHECK(other.message.find("unregistered_path") == std::string::npos);
}

TEST_CASE("plugin registry: a kept LV2 approval goes to the plugin it names", "[host][registry][lv2]") {
    const std::string bundle = "/usr/lib/lv2/many.lv2";
    PluginRegistry registry;
    registry.addScanned("lv2", bundle, "Amp", "urn:example:amp");
    registry.addScanned("lv2", bundle, "Delay", "urn:example:delay");
    CHECK(registry.restore(PluginInstall{"lv2", bundle, "urn:example:delay", "Delay", true}));
    CHECK(registry.find("lv2", bundle, "urn:example:delay")->approved);
    CHECK_FALSE(registry.find("lv2", bundle, "urn:example:amp")->approved);
    // An approval for a plugin the bundle no longer holds, or one that names none of several, adds nothing.
    CHECK_FALSE(registry.restore(PluginInstall{"lv2", bundle, "urn:example:gone", "Gone", true}));
    CHECK_FALSE(registry.restore(PluginInstall{"lv2", bundle, std::nullopt, "?", true}));
    CHECK(registry.installs().size() == 2);
    CHECK_FALSE(registry.find("lv2", bundle, "urn:example:amp")->approved);

    // Two bundles that hold the same plugin: two installs of it, the hint choosing.
    PluginRegistry copies;
    for (const char* path : {"/a/x.lv2", "/b/x.lv2"}) {
        copies.addScanned("lv2", path, "Amp", "urn:example:amp");
        REQUIRE(copies.approve("lv2", path, true, "urn:example:amp") == ApproveOutcome::done);
    }
    CHECK(copies.resolve("lv2", "urn:example:amp", "/b/x.lv2").install->path == "/b/x.lv2");
    CHECK(copies.resolve("lv2", "urn:example:amp", "").message.find("ambiguous") != std::string::npos);
    // A bundle of one plugin is named by its path alone, as every other format's install.
    CHECK(copies.find("lv2", "/a/x.lv2") != nullptr);
    CHECK(copies.approve("lv2", "/a/x.lv2", false) == ApproveOutcome::done);
    CHECK_FALSE(copies.find("lv2", "/a/x.lv2", "urn:example:amp")->approved);
}

TEST_CASE("plugin registry: the other formats stay one install a path, whatever uid is named", "[host][registry]") {
    PluginRegistry registry;
    registry.addScanned("clap", "/p/shell.clap", "shell", "org.example.ignored");
    REQUIRE(registry.installs().size() == 1);
    CHECK_FALSE(registry.installs().front().uid.has_value());  // known once probed
    REQUIRE(registry.setProbed("clap", "/p/shell.clap", "org.example.one", "One"));
    REQUIRE(registry.approve("clap", "/p/shell.clap", true) == ApproveOutcome::done);
    // Another plugin of the library moves the install to it, and takes the approval away.
    REQUIRE(registry.setProbed("clap", "/p/shell.clap", "org.example.two", "Two"));
    CHECK(registry.installs().size() == 1);
    CHECK(registry.find("clap", "/p/shell.clap", "org.example.one") == registry.find("clap", "/p/shell.clap"));
    CHECK_FALSE(registry.find("clap", "/p/shell.clap")->approved);
    CHECK(registry.find("clap", "/p/shell.clap")->uid == std::optional<std::string>{"org.example.two"});
}
