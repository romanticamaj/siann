#pragma once

// Offline rendering of a session document (M1). The document compiles into the
// same graph code the realtime engine will use: per track, a clip player into
// a track fader into the master bus. The rendered output is shifted by the
// graph's total latency, so it lines up with the timeline.

#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/graph/midi_source.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/media/audio.hpp"
#include "siann/model/document.hpp"

namespace siann::engine {

class EngineError : public std::runtime_error {
public:
    EngineError(std::string code, const std::string& message);

    // One of: media_missing, media_hash_mismatch, media_mismatch,
    // invalid_render_range.
    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

// Decoded media by content hash.
struct MediaLibrary {
    std::map<hash::Digest, std::shared_ptr<const graph::PlanarAudio>> media;
};

// Reads and decodes one media file from <bundle>/media, checking its hash and
// shape against the entity (media_missing, media_hash_mismatch,
// media_mismatch).
media::AudioBuffer readMedia(const model::Media& entity, const std::filesystem::path& bundle);

// Decodes every media file the document references from <bundle>/media and
// checks each file's hash and shape against its media entity.
MediaLibrary loadMedia(const model::Document& document, const std::filesystem::path& bundle);

// A document's clips resolved to the timeline, per track in track order. The
// offline graph (compileDocument) and the streaming graph (siann-playback)
// are both built from this, so they agree by construction. Pointers refer
// into the document.
struct FlatClip {
    std::int64_t timelineStart = 0;  // samples
    std::int64_t sourceStart = 0;    // media frames
    std::int64_t length = 0;         // frames
    float gain = 1.0f;
    const model::Media* media = nullptr;
    graph::ClipFade fade{};  // m5b-engine-clip-fades
    // m6a-engine-clip-mute: left out of the clip player and the stream; still
    // counted by documentEnd().
    bool muted = false;
};

// The graph's form of a clip's fades.
graph::ClipFade clipFade(const model::Clip& clip) noexcept;

struct FlatTrack {
    const model::Track* track = nullptr;
    bool silenced = false;      // muted or solo-silenced
    bool soloSilenced = false;  // in soloSilencedRefs (a solo exists and it neither is one nor reaches or is reached by one)
    std::vector<FlatClip> clips;
};

std::vector<FlatTrack> flattenClips(const model::Document& document);

// What an instrument track plays (m6b-midi-graph; spec, "MIDI", MIDI playback): the
// events of its unmuted MIDI clips at their samples, every position converted through
// the tempo map once. A key a clip still holds at its end gets a note-off there. In
// playing order: by sample, at one sample the clip that starts first, then clip id.
std::vector<graph::FlatMidiEvent> flattenMidi(const model::Document& document, const model::Track& track);

// The solo-silence set of "Channels and I/O" (m5b-engine-buses-sends), as refs
// "track:<id>" and "bus:<id>". A solo exists when any track or bus is soloed. X
// reaches Y when Y is X's output bus, the target bus of one of X's enabled
// sends, or reached by either. While a solo exists, a track or bus that is not
// soloed, reaches no soloed channel and is reached by none is in the set; the
// master never is. Empty while nothing is soloed. Mute plays no part.
std::set<std::string> soloSilencedRefs(const model::Document& document);

struct FlatBus {
    const model::Bus* bus = nullptr;
    bool soloSilenced = false;
};

// The document's buses in compile order (topological over output): each bus
// after every bus that outputs to it, ties in root.busOrder. Pointers refer into
// the document, which must be valid (no routing cycle).
std::vector<FlatBus> flattenBuses(const model::Document& document);

// The nodes for a document's plugin slots (m4-plugin-node): the live instance
// table (siann-playback) and a render's own instance set implement it. A slot
// it returns nullptr for compiles as pass-through, like a missing plugin.
// A plugin slot's reading lanes (m6a-precision): per lane the parameter id it
// names (the instance's PluginParameterInfo::id) and its curve in the normalized
// domain.
struct SlotLane {
    std::string param;
    graph::AutomationCurve curve;
};

class PluginNodeSource {
public:
    virtual ~PluginNodeSource() = default;
    // A node with `channels` inputs and outputs (the track's channels).
    virtual std::unique_ptr<graph::Node> pluginNode(const model::PluginSlot& slot, int channels) const = 0;
    // The same, evaluating the slot's lanes: a source that hosts the instance
    // maps each lane's parameter id to its index (a lane on an id the instance
    // does not list evaluates nothing). By default the lanes are not evaluated.
    virtual std::unique_ptr<graph::Node> lanedPluginNode(const model::PluginSlot& slot, int channels,
                                                         const std::vector<SlotLane>& lanes) const {
        (void)lanes;
        return pluginNode(slot, channels);
    }
};

// The reading automation lanes of a document (m6a-lanes), compiled to curves
// and keyed by target ref: "track:<id>", "bus:<id>", "send:<id>" and
// "master:master". `gain` holds a gain lane, or a send's level lane; `pan` a pan
// lane. A lane with read false or without points is left out, so its target
// compiles exactly as without a lane. The offline graph (compileDocument,
// wireMix) and the realtime graph (siann-playback) both build from this, so
// they evaluate the same segments.
// A "plugin_slot:<id>" key holds the slot's lanes in `parameters` instead
// (m6a-precision), in lane id order.
struct TargetCurves {
    graph::AutomationCurve gain;
    graph::AutomationCurve pan;
    std::vector<SlotLane> parameters;
};

std::map<std::string, TargetCurves> flattenAutomation(const model::Document& document);

// The lanes of a plugin slot (none without a lane).
const std::vector<SlotLane>& slotLanes(const std::map<std::string, TargetCurves>& automation,
                                       const std::string& slotId);

// The fader lanes of a target key (empty curves without a lane).
graph::FaderLanes faderLanes(const std::map<std::string, TargetCurves>& automation, const std::string& key);

// Gives `source`, the first node of an instrument track's strip, what the track plays
// and joins it to `node`, the node of `slot`; both compilers call it for each slot of
// an instrument track. Does nothing, with false returned and the track silent, unless
// the slot is the track's first, not bypassed, and its plugin takes MIDI.
bool playInstrument(const model::Document& document, const model::Track& track, const model::PluginSlot& slot,
                    graph::MidiSourceNode& source, graph::Node& node);

// The VCA a channel follows (m6c-groups-vca; spec, "Channels and I/O", M6c
// derived gain): the gain and the mute of the VCA of the group that holds `ref`
// ("track:<id>" or "bus:<id>"), or 0 dB and not muted without one. A fader
// takes them as TrackFaderNode::kVcaGainMilliDb and kVcaMute; a member track's
// sends are muted by either mute (SendNode::kSourceMute).
struct VcaState {
    std::int32_t gainMilliDb = 0;
    bool mute = false;
};

VcaState vcaState(const model::Document& document, std::string_view ref);

// The two taps of a track the mix wiring needs (graph nodes of the caller's builder).
struct TrackTaps {
    graph::NodeId preFader = 0;   // the last insert, or the player without inserts (the track's channels)
    graph::NodeId postFader = 0;  // the fader's output, or a node passing it through (stereo)
    // The track's MonitorInputNode in the realtime graph (m5b-engine-monitoring):
    // its output edge and each send's edge into its bus are low-latency edges
    // that follow the node (GraphBuilder::connectLowLatency). The offline graph
    // has none.
    std::optional<graph::NodeId> monitor;
};

// What compileForPlayback adds to the mix wiring: a callback per bus insert node
// (its slot map) and the node a bus fader feeds its destination through (its meter).
struct MixHooks {
    std::function<void(const model::PluginSlot&, graph::NodeId)> insert;
    std::function<graph::NodeId(const model::Bus&, graph::NodeId fader)> afterFader;
};

struct MixWiring {
    std::map<std::string, graph::NodeId> busFaders;  // by bus id
    std::map<std::string, graph::NodeId> sends;      // SendNode by send id
};

// The buses and sends of a document (m5b-engine-buses-sends), shared by the
// offline and the realtime graph: per bus (flattenBuses order) a BusNode sum,
// its inserts (stereo, with a source), a TrackFaderNode(2, ...) and its
// destination (another bus's sum or `master`); per track its postFader tap to
// its output; per send a SendNode from the track's preFader or postFader tap to
// the bus's sum. `tracks` maps every flat track's id to its taps.
MixWiring wireMix(graph::GraphBuilder& builder, const model::Document& document, graph::NodeId master,
                  const std::vector<FlatTrack>& flat, const std::map<std::string, TrackTaps>& tracks,
                  const PluginNodeSource* plugins, const MixHooks& hooks = {});

// The master strip (m6c-engine-master-channel; spec, "Master path"), shared by the
// offline and the realtime graph: from `sum`, the master BusNode, the master's
// inserts (stereo, with a source, in master.inserts order; a slot without a node
// passes through; `insert` is told each node) and its fader "master.gain" (a
// stereo TrackFaderNode at pan centre: the gain, then the mute, with the
// "master:master" lanes), which is returned. Exactly 1.0f at 0 dB unmuted, so a
// document without the entity renders as before.
graph::NodeId wireMaster(graph::GraphBuilder& builder, const model::Document& document, graph::NodeId sum,
                         const PluginNodeSource* plugins, const std::map<std::string, TargetCurves>& automation,
                         const std::function<void(const model::PluginSlot&, graph::NodeId)>& insert = {});

// m6c-sidechain (spec, "Channels and I/O"): the key port a slot's node gets, 2
// (the source's stereo post-fader signal) when the slot has a sidechain, is not
// bypassed and the instance reports channels on its sidechain port
// (sidechainChannels() above 0, after the owner's setSidechainEnabled), else 0
// (no edge). The capability flag alone is not enough: a plugin that refused its
// sidechain bus gets no port, no edge and no latency from the key's path.
// Every PluginNodeSource that hosts instances gives its node this many.
int keyChannels(const model::PluginSlot& slot, const host::PluginInstance& instance);
// m6c-sidechain, shared by the offline and the realtime graph, after wireMix and
// wireMaster: for every slot in `slotNodes` (slot id to its node) whose node has a
// key port, an ordinary edge from its source's post-fader tap (`tracks`' postFader,
// or the bus's fader in `wiring`) into port 1. The compiler aligns it with the
// main input. A source missing from the maps adds nothing.
void wireSidechains(graph::GraphBuilder& builder, const model::Document& document,
                    const std::map<std::string, graph::NodeId>& slotNodes,
                    const std::map<std::string, TrackTaps>& tracks, const MixWiring& wiring);
// Per track: clip player (an instrument track: MidiSourceNode), the track's inserts in
// order (with a source), fader, into its output (the master bus or a bus, see wireMix).
// Without a source every slot passes audio through and an instrument track is silent.
std::unique_ptr<graph::PreparedGraph> compileDocument(const model::Document& document, const MediaLibrary& library,
                                                      int maxBlockFrames, const PluginNodeSource* plugins = nullptr);

// End of the last clip, audio or MIDI, in samples; 0 for an empty session.
std::int64_t documentEnd(const model::Document& document);

struct RenderOptions {
    std::int64_t start = 0;
    std::int64_t frames = -1;  // -1: from start to documentEnd()
    int blockFrames = 512;
};

// Renders `frames` frames of a compiled graph from timeline position `start`,
// in blocks of its maximum block size, shifted by its total latency (it
// processes frames + totalLatency() and drops the first totalLatency()), so
// output frame i is timeline sample start + i. Interleaved, with the graph's
// output channel count; info.sampleRate is `sampleRate`. The graph must be
// fresh: its delay lines start silent.
media::AudioBuffer renderGraph(graph::PreparedGraph& prepared, std::int64_t start, std::int64_t frames,
                               std::int64_t sampleRate = 0);

// Stereo, 32-bit float, at the session rate. With plugins, the slots' nodes come
// from them (a render's own instances); without, every slot passes through.
media::AudioBuffer renderOffline(const model::Document& document, const MediaLibrary& library,
                                 const RenderOptions& options = {}, const PluginNodeSource* plugins = nullptr);

}  // namespace siann::engine
