#pragma once

// PluginHost for LV2 through lilv (m7-headless-host; architecture spec, "siann-host:
// two targets, one interface", "Embedded Linux"). lilv and the LV2 headers stay
// behind this header. Main thread, as interfaces.hpp says, except where it says
// otherwise.
//
// Scanning reads Turtle only: scan() reads the bundles of LV2_PATH (or
// ~/.lv2:/usr/local/lib/lv2:/usr/lib/lv2) and of `extraDirectories` (a directory
// that is a bundle, or each bundle directly inside it) and lists every plugin as
// format "lv2", uid its URI, path its bundle directory (canonical) and name its
// doap:name, without opening a plugin binary: one descriptor per plugin, so a bundle
// of several is listed once for each ({path, uid} is the install; spec, M7
// amendment 6). scanPath() does the same for one bundle and adds the vendor, the
// version (lv2:minorVersion.lv2:microVersion) and hasEditor, which is false: the
// headless target shows no editors.
//
// What code loads (Protocol v0 item 21; spec, M7 amendment 4): the path decides. lilv
// answers a plugin's lv2:binary from everything a world holds, so this host never
// puts two bundles in one world: scan and scanPath read each bundle in a world of
// its own and drop it, and instantiate() reads the named bundle, alone, into a new
// world that the instance keeps. A bundle elsewhere that declares the same plugin
// changes neither what is listed for this one nor what loads. Before the plugin is
// opened, the library lilv would open (lilv_plugin_get_library_uri) is resolved,
// links included, and refused unless it is a file inside the bundle's directory.
// setPathRefusal() gives the host the engine's rule for paths that never load (a
// share, the session's bundle): a refused bundle is skipped by scan before its
// Turtle is read and is plugin_load_failed for scanPath and instantiate, and so is
// a library the rule refuses.
//
// instantiate() opens the plugin named by the uid in the bundle the path names;
// without a uid, the bundle's plugin when it holds one. It throws plugin_not_found
// for a path or uid that names nothing (a bundle of several and no uid included),
// and plugin_load_failed for a plugin that needs a feature this host does not
// supply, has a port of a type it does not connect, has more than 31 audio channels
// either way, has its binary outside its bundle, or fails to instantiate.
//
// The features supplied: urid:map and urid:unmap (one map per host, every URI the
// host uses mapped at instantiate), options:options with the sample rate and the
// buf-size bounds (minBlockLength 0, maxBlockLength, sequenceSize, nominalBlockLength),
// and buf-size:boundedBlockLength. A plugin's lv2:optionalFeature it does not get is
// its own business.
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
// by symbol and the plugin's state:interface properties (POD only). setState checks
// the values as a caller's: one that is not finite is bad_state and changes nothing,
// one outside its port's [lv2:minimum, lv2:maximum] is clamped to it.

#include <functional>
#include <memory>
#include <optional>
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

    // Why a path may not be read or run ("unc_path", "inside_bundle"), or nothing.
    // The engine passes model::pluginPathRefusal over its session; without one,
    // no path is refused. Main thread, before the calls it is to apply to.
    using PathRefusal = std::function<std::optional<std::string>(const std::string& path)>;
    void setPathRefusal(PathRefusal refusal);

    struct World;
    struct Urids;

private:
    std::shared_ptr<Urids> urids_;  // urid:map, one table for the host
    PathRefusal refusal_;
};

}  // namespace siann::host
