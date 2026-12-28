#pragma once

// PluginHost for LV2 through lilv (m7-headless-host; architecture spec, "siann-host:
// two targets, one interface", "Embedded Linux"). lilv and the LV2 headers stay
// behind this header. Main thread, as interfaces.hpp says, except where it says
// otherwise.
//
// Scanning reads Turtle only: scan() loads the bundles of LV2_PATH (or lilv's default
// path) and of every `*.lv2` directory in `extraDirectories`, and lists each plugin
// as format "lv2", uid its URI, path its bundle directory and name its doap:name,
// without opening a plugin binary. scanPath() does the same for one bundle and adds
// the vendor, the version (lv2:minorVersion.lv2:microVersion) and hasEditor, which
// is false: the headless target shows no editors. instantiate() opens the plugin
// named by the uid in the bundle the path names (the bundle decides the install);
// without a uid, that bundle's first plugin. It throws plugin_not_found for a path
// or uid that names nothing, and plugin_load_failed for a plugin that needs a feature
// this host does not supply, has a port of a type it does not connect, has more than
// 31 audio channels either way, or fails to instantiate.
//
// The features supplied: urid:map and urid:unmap (one map per host, every URI the
// host uses mapped at instantiate), options:options with the sample rate and the
// buf-size bounds (minBlockLength 0, maxBlockLength, sequenceSize, nominalBlockLength),
// buf-size:boundedBlockLength, and state:loadDefaultState. A plugin's lv2:optionalFeature
// it does not get is its own business.
//
// An instance: control input ports are its parameters, by port symbol, then its
// control output ports (read only, automatable false). Values are normalized over the
// port's lv2:minimum and lv2:maximum. A main-thread setParameter is copied into the
// port before the next run(); a block's parameterValue events are applied before
// run(), the last per parameter winning and offsets ignored, so LV2 is block-accurate
// (spec, "Precision contract"). An atom input port that supports midi:MidiEvent makes
// midiInput true and gets each MIDI event at its offset, in an atom sequence; an atom
// output port is read for midiOutputSysex and midiOutputOverflows (more than 2048
// events in a block). The port with lv2:reportsLatency (or the lv2:latency
// designation) gives latencyFrames; a change read after a run() is reported through
// the event sink from that thread. LV2 has no tail: tailFrames() is 0.
//
// What runs the plugin outside process() runs under a pause that holds process() out
// (input passes through dry, note-offs owed to the next processed block): getState
// and setState (LV2's state interface is in the instantiation class), and a
// setParameter or setState while no blocks are coming, which also runs one silent
// block so the plugin's latency port says where the change left it. process() takes
// no lock and does not allocate.
//
// State blobs are the envelope of state_envelope.hpp around the control input values
// by symbol and the plugin's state:interface properties (POD only).

#include <memory>
#include <string>
#include <vector>

#include "siann/host/interfaces.hpp"
#include "siann/host/plugin_error.hpp"

namespace siann::host {

class Lv2PluginHost final : public PluginHost {
public:
    Lv2PluginHost();
    ~Lv2PluginHost() override;
    Lv2PluginHost(const Lv2PluginHost&) = delete;
    Lv2PluginHost& operator=(const Lv2PluginHost&) = delete;

    std::vector<PluginDescriptor> scan(const std::vector<std::string>& extraDirectories = {}) override;
    std::vector<PluginDescriptor> scanPath(const std::string& path) override;
    std::unique_ptr<PluginInstance> instantiate(const PluginDescriptor& descriptor, std::int64_t sampleRate,
                                                int maxBlockFrames) override;

    struct World;

private:
    std::shared_ptr<World> world_;
};

}  // namespace siann::host
