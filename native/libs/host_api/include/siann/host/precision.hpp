#pragma once

// The automation precision per target (m6a-precision; architecture spec,
// "Automation", "Precision contract" and its M6a amendments): "sample" means
// every lane point lands on its own sample, "block" that a lane is evaluated at
// the block's first sample and applied before the plugin processes the block.
// engine.capabilities answers features.automation.precision from this table:
// "builtin" always, a format when the engine hosts it. The table in
// docs/schemas/protocol-plugins-v0.md ("Automation precision") lists the same
// rows; test/precision-docs.test.js holds the two equal.

#include <array>
#include <string_view>

namespace siann::host {

struct AutomationPrecision {
    std::string_view target;     // "builtin", or a plugin format
    std::string_view precision;  // "sample" or "block"
};

inline constexpr std::array<AutomationPrecision, 5> kAutomationPrecision{{
    {"builtin", "sample"},
    {"clap", "sample"},
    {"vst3", "block"},
    {"au", "block"},
    {"lv2", "block"},
}};

}  // namespace siann::host
