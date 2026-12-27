#include "siann/engine/offline.hpp"

#include <algorithm>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <utility>
#include <vector>

#include "siann/graph/plugin_node.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/session/media_import.hpp"
#include "siann/time/tempo_map.hpp"

namespace siann::engine {

using graph::BusNode;
using graph::ClipPlayerNode;
using graph::GraphBuilder;
using graph::NodeId;
using graph::PlanarAudio;
using graph::TrackFaderNode;

EngineError::EngineError(std::string code, const std::string& message)
    : std::runtime_error(message), code_(std::move(code)) {}

namespace {

std::int64_t timelineStart(const model::Clip& clip, const time::TempoMap& tempo, std::int64_t rate) {
    if (clip.position.domain == time::Domain::audio) {
        return clip.position.value;
    }
    return tempo.toAudio(time::MusicTime{clip.position.value}, rate).samples;
}

}  // namespace

media::AudioBuffer readMedia(const model::Media& entity, const std::filesystem::path& bundle) {
    const auto file = session::mediaPath(bundle, entity.contentHash, entity.format);
    if (!std::filesystem::exists(file)) {
        throw EngineError("media_missing", "media " + entity.id + " has no file at " + file.string());
    }
    const std::string bytes = io::readFile(file);
    if (hash::sha256(bytes) != entity.contentHash) {
        throw EngineError("media_hash_mismatch", "the file for media " + entity.id + " does not match its hash");
    }
    media::AudioBuffer decoded = media::decode(bytes);
    if (decoded.info.channels != entity.channels || decoded.info.frames != entity.frames ||
        decoded.info.sampleRate != entity.sampleRate) {
        throw EngineError("media_mismatch", "the file for media " + entity.id + " differs from its entity");
    }
    return decoded;
}

MediaLibrary loadMedia(const model::Document& document, const std::filesystem::path& bundle) {
    MediaLibrary library;
    for (const model::Media* media : document.allMedia()) {
        if (library.media.count(media->contentHash) != 0) {
            continue;
        }
        const media::AudioBuffer decoded = readMedia(*media, bundle);
        auto planar = std::make_shared<PlanarAudio>();
        planar->channels = decoded.info.channels;
        planar->frames = decoded.info.frames;
        planar->data.assign(static_cast<std::size_t>(planar->channels),
                            std::vector<float>(static_cast<std::size_t>(planar->frames)));
        const auto channels = static_cast<std::size_t>(planar->channels);
        for (std::size_t i = 0; i < static_cast<std::size_t>(planar->frames); ++i) {
            for (std::size_t c = 0; c < channels; ++c) {
                planar->data[c][i] = decoded.samples[i * channels + c];
            }
        }
        library.media.emplace(media->contentHash, std::move(planar));
    }
    return library;
}

std::set<std::string> soloSilencedRefs(const model::Document& document) {
    const auto tracks = document.tracksInOrder();
    const auto buses = document.allBuses();
    const bool anySolo = std::any_of(tracks.begin(), tracks.end(), [](const model::Track* t) { return t->solo; }) ||
                         std::any_of(buses.begin(), buses.end(), [](const model::Bus* b) { return b->solo; });
    std::set<std::string> silenced;
    if (!anySolo) {
        return silenced;
    }
    // Direct successors: the output bus and, for a track, its enabled sends' buses.
    std::map<std::string, std::vector<std::string>> next;
    std::map<std::string, bool> soloed;
    for (const model::Track* t : tracks) {
        const std::string ref = "track:" + t->id;
        soloed[ref] = t->solo;
        auto& out = next[ref];
        if (t->output) {
            out.push_back("bus:" + *t->output);
        }
        for (const model::Send* s : document.sendsOnTrack(t->id)) {
            if (s->enabled) {
                out.push_back("bus:" + s->busId);
            }
        }
    }
    for (const model::Bus* b : buses) {
        const std::string ref = "bus:" + b->id;
        soloed[ref] = b->solo;
        auto& out = next[ref];
        if (b->output) {
            out.push_back("bus:" + *b->output);
        }
    }
    // Everything each channel reaches (bus chains are acyclic in a valid document).
    std::map<std::string, std::set<std::string>> reach;
    for (const auto& [ref, ignored] : next) {
        std::set<std::string>& reached = reach[ref];
        std::vector<std::string> stack = next[ref];
        while (!stack.empty()) {
            const std::string at = std::move(stack.back());
            stack.pop_back();
            if (!reached.insert(at).second) {
                continue;
            }
            const auto found = next.find(at);
            if (found != next.end()) {
                stack.insert(stack.end(), found->second.begin(), found->second.end());
            }
        }
    }
    std::set<std::string> audible;  // soloed, reaching a soloed channel, or reached by one
    for (const auto& [ref, reached] : reach) {
        const bool isSoloed = soloed[ref];
        if (isSoloed) {
            audible.insert(ref);
            audible.insert(reached.begin(), reached.end());
        }
        if (std::any_of(reached.begin(), reached.end(), [&](const std::string& r) { return soloed[r]; })) {
            audible.insert(ref);
        }
    }
    for (const auto& [ref, ignored] : next) {
        if (audible.count(ref) == 0) {
            silenced.insert(ref);
        }
    }
    return silenced;
}

std::vector<FlatBus> flattenBuses(const model::Document& document) {
    const auto silenced = soloSilencedRefs(document);
    const std::vector<const model::Bus*> order = document.busesInOrder();
    // Kahn over output edges: a bus is ready once every bus feeding it is placed.
    std::map<std::string, int> feeding;
    for (const model::Bus* b : order) {
        feeding.emplace(b->id, 0);
    }
    for (const model::Bus* b : order) {
        if (b->output && feeding.count(*b->output) != 0) {
            ++feeding[*b->output];
        }
    }
    std::vector<FlatBus> out;
    std::set<std::string> placed;
    while (out.size() < order.size()) {
        bool progressed = false;
        for (const model::Bus* b : order) {
            if (placed.count(b->id) != 0 || feeding[b->id] != 0) {
                continue;
            }
            placed.insert(b->id);
            out.push_back(FlatBus{b, silenced.count("bus:" + b->id) != 0});
            if (b->output && feeding.count(*b->output) != 0) {
                --feeding[*b->output];
            }
            progressed = true;
            break;  // restart, so ties keep busOrder
        }
        if (!progressed) {
            throw EngineError("routing_cycle", "the document's bus outputs form a cycle");
        }
    }
    return out;
}

std::map<std::string, TargetCurves> flattenAutomation(const model::Document& document) {
    std::map<std::string, TargetCurves> out;
    for (const model::AutomationLane* lane : document.allAutomationLanes()) {
        if (!lane->read || lane->points.empty()) {
            continue;  // the static value applies, bit for bit
        }
        std::vector<graph::AutomationPoint> points;
        points.reserve(lane->points.size());
        for (const model::AutomationPoint& point : lane->points) {
            points.push_back(graph::AutomationPoint{point.position, point.value});
        }
        TargetCurves& curves = out[lane->target.ref];
        if (lane->target.ref.rfind("plugin_slot:", 0) == 0) {
            // m6a-precision: a plugin parameter, normalized millionths.
            curves.parameters.push_back(
                SlotLane{lane->target.param, graph::AutomationCurve(points, graph::AutomationDomain::normalized)});
        } else if (lane->target.param == "pan") {
            curves.pan = graph::AutomationCurve(points, graph::AutomationDomain::linear);
        } else {
            curves.gain = graph::AutomationCurve(points, graph::AutomationDomain::gain);
        }
    }
    return out;
}

const std::vector<SlotLane>& slotLanes(const std::map<std::string, TargetCurves>& automation,
                                       const std::string& slotId) {
    static const std::vector<SlotLane> none;
    const auto found = automation.find("plugin_slot:" + slotId);
    return found == automation.end() ? none : found->second.parameters;
}

graph::FaderLanes faderLanes(const std::map<std::string, TargetCurves>& automation, const std::string& key) {
    const auto found = automation.find(key);
    if (found == automation.end()) {
        return {};
    }
    return graph::FaderLanes{found->second.gain, found->second.pan};
}

VcaState vcaState(const model::Document& document, std::string_view ref) {
    const model::Vca* vca = document.vcaFor(ref);
    return vca == nullptr ? VcaState{} : VcaState{vca->gain.milliDb, vca->mute};
}

MixWiring wireMix(GraphBuilder& builder, const model::Document& document, NodeId master,
                  const std::vector<FlatTrack>& flat, const std::map<std::string, TrackTaps>& tracks,
                  const PluginNodeSource* plugins, const MixHooks& hooks) {
    MixWiring wiring;
    const std::vector<FlatBus> buses = flattenBuses(document);
    const std::map<std::string, TargetCurves> automation = flattenAutomation(document);
    std::map<std::string, NodeId> sums;
    for (const FlatBus& entry : buses) {
        sums.emplace(entry.bus->id, builder.add(std::make_unique<BusNode>(2), "bus." + entry.bus->id));
    }
    auto destination = [&](const std::optional<std::string>& output) {
        return output ? sums.at(*output) : master;
    };
    for (const FlatBus& entry : buses) {
        const model::Bus& bus = *entry.bus;
        NodeId previous = sums.at(bus.id);
        if (plugins != nullptr) {
            for (const model::PluginSlot* slot : document.slotsOnBus(bus.id)) {
                if (auto node = plugins->lanedPluginNode(*slot, 2, slotLanes(automation, slot->id))) {
                    const NodeId insert = builder.add(std::move(node), "bus." + bus.id + ".insert." + slot->id);
                    if (hooks.insert) {
                        hooks.insert(*slot, insert);
                    }
                    builder.connect(previous, insert);
                    previous = insert;
                }
            }
        }
        const VcaState vca = vcaState(document, "bus:" + bus.id);
        const NodeId fader = builder.add(
            std::make_unique<TrackFaderNode>(2, bus.gain.milliDb, bus.pan, bus.mute, entry.soloSilenced,
                                             faderLanes(automation, "bus:" + bus.id), vca.gainMilliDb, vca.mute),
            "bus." + bus.id + ".fader");
        builder.connect(previous, fader);
        wiring.busFaders.emplace(bus.id, fader);
        const NodeId out = hooks.afterFader ? hooks.afterFader(bus, fader) : fader;
        builder.connect(out, destination(bus.output));
    }
    for (const FlatTrack& entry : flat) {
        const model::Track& track = *entry.track;
        const TrackTaps& taps = tracks.at(track.id);
        // A monitored track's edge into the master or a bus, and each send's edge
        // into its bus, skip the compensation while it passes input
        // (m5b-engine-monitoring).
        const auto connect = [&builder, &taps](graph::NodeId from, graph::NodeId to) {
            if (taps.monitor) {
                builder.connectLowLatency(from, to, *taps.monitor);
            } else {
                builder.connect(from, to);
            }
        };
        connect(taps.postFader, destination(track.output));
        // A muted VCA silences the track's sends, pre-fader ones too (m6c-groups-vca).
        const bool sourceMute = track.mute || vcaState(document, "track:" + track.id).mute;
        for (const model::Send* send : document.sendsOnTrack(track.id)) {
            const int channels = send->pre ? track.channels : 2;
            const NodeId node = builder.add(
                std::make_unique<graph::SendNode>(channels, send->level.milliDb, send->enabled, sourceMute,
                                                  entry.soloSilenced, faderLanes(automation, "send:" + send->id).gain),
                "send." + send->id);
            // The send's own input needs no compensation (one input); its edge
            // into the bus is the one that would delay the monitored input.
            builder.connect(send->pre ? taps.preFader : taps.postFader, node);
            connect(node, sums.at(send->busId));
            wiring.sends.emplace(send->id, node);
        }
    }
    return wiring;
}

graph::NodeId wireMaster(GraphBuilder& builder, const model::Document& document, NodeId sum,
                         const PluginNodeSource* plugins, const std::map<std::string, TargetCurves>& automation,
                         const std::function<void(const model::PluginSlot&, NodeId)>& insert) {
    NodeId previous = sum;
    if (plugins != nullptr) {
        for (const model::PluginSlot* slot : document.slotsOnMaster()) {
            if (auto node = plugins->lanedPluginNode(*slot, 2, slotLanes(automation, slot->id))) {
                const NodeId added = builder.add(std::move(node), "master.insert." + slot->id);
                if (insert) {
                    insert(*slot, added);
                }
                builder.connect(previous, added);
                previous = added;
            }
        }
    }
    const model::Master* master = document.master();
    const NodeId fader = builder.add(
        std::make_unique<TrackFaderNode>(2, master != nullptr ? master->gain.milliDb : 0, 0,
                                         master != nullptr && master->mute, false,
                                         faderLanes(automation, "master:master")),
        "master.gain");
    builder.connect(previous, fader);
    return fader;
}

int keyChannels(const model::PluginSlot& slot, const host::PluginInstance& instance) {
    return slot.sidechain && !slot.bypass && instance.capabilities().sidechain ? 2 : 0;
}

void wireSidechains(GraphBuilder& builder, const model::Document& document,
                    const std::map<std::string, NodeId>& slotNodes, const std::map<std::string, TrackTaps>& tracks,
                    const MixWiring& wiring) {
    for (const auto& [slotId, nodeId] : slotNodes) {
        const graph::Node* node = builder.node(nodeId);
        const model::PluginSlot* slot = document.pluginSlot(slotId);
        if (node == nullptr || slot == nullptr || !slot->sidechain || node->inputPorts().size() < 2) {
            continue;  // no key port: the instance has no sidechain, or the slot is bypassed
        }
        std::optional<NodeId> source;
        if (!slot->sidechain->trackId.empty()) {
            if (const auto found = tracks.find(slot->sidechain->trackId); found != tracks.end()) {
                source = found->second.postFader;
            }
        } else if (const auto found = wiring.busFaders.find(slot->sidechain->busId);
                   found != wiring.busFaders.end()) {
            source = found->second;
        }
        if (source) {
            builder.connect(*source, nodeId, 1);  // aligned with the main input by the compiler
        }
    }
}

graph::ClipFade clipFade(const model::Clip& clip) noexcept {
    const auto curve = [](model::FadeCurve c) {
        return c == model::FadeCurve::equal_power ? graph::FadeCurve::equal_power : graph::FadeCurve::linear;
    };
    return graph::ClipFade{clip.fadeIn.length, curve(clip.fadeIn.curve), clip.fadeOut.length,
                           curve(clip.fadeOut.curve)};
}

std::vector<FlatTrack> flattenClips(const model::Document& document) {
    const auto& root = document.root();
    const time::TempoMap tempo(root.tempo);
    const auto tracks = document.tracksInOrder();
    const std::set<std::string> silencedBySolo = soloSilencedRefs(document);
    std::vector<FlatTrack> flat;
    flat.reserve(tracks.size());
    for (const model::Track* track : tracks) {
        FlatTrack& entry = flat.emplace_back();
        entry.track = track;
        entry.soloSilenced = silencedBySolo.count("track:" + track->id) != 0;
        entry.silenced = track->mute || entry.soloSilenced;
        for (const model::Clip* clip : document.clipsOnTrack(track->id)) {
            entry.clips.push_back(FlatClip{timelineStart(*clip, tempo, root.sampleRate), clip->sourceStart,
                                           clip->length, graph::gainFromMilliDb(clip->gain.milliDb),
                                           document.media(clip->mediaId), clipFade(*clip), clip->muted});
        }
    }
    return flat;
}

std::vector<graph::FlatMidiEvent> flattenMidi(const model::Document& document, const model::Track& track) {
    const auto& root = document.root();
    const time::TempoMap tempo(root.tempo);
    const auto sampleAt = [&](const model::MidiClip& clip, std::int64_t tick) {
        return tempo.toAudio(time::MusicTime{clip.position.ticks + tick}, root.sampleRate).samples;
    };
    std::vector<std::pair<std::int64_t, const model::MidiClip*>> clips;
    for (const model::MidiClip* clip : document.midiClipsOnTrack(track.id)) {
        if (!clip->muted) {
            clips.emplace_back(sampleAt(*clip, 0), clip);
        }
    }
    // midiClipsOnTrack is in id order.
    std::stable_sort(clips.begin(), clips.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    std::vector<graph::FlatMidiEvent> out;
    for (const auto& [start, clip] : clips) {
        host::HeldNotes held;
        for (const model::MidiEvent& event : clip->events) {
            out.push_back(graph::FlatMidiEvent{sampleAt(*clip, event.tick), event.status, event.data1, event.data2});
            if (host::isNoteOn(event.status, event.data2)) {
                held.press(host::noteKey(event.status, event.data1));
            } else if (host::isNoteOff(event.status, event.data2)) {
                held.release(host::noteKey(event.status, event.data1));
            }
        }
        const std::int64_t end = sampleAt(*clip, clip->length);
        held.releaseAll(0, host::HeldNotes::kKeys, [&](const host::BlockEvent& off) {
            out.push_back(graph::FlatMidiEvent{end, host::midiStatus(off), host::midiData1(off), host::midiData2(off)});
        });
    }
    std::stable_sort(out.begin(), out.end(), [](const graph::FlatMidiEvent& a, const graph::FlatMidiEvent& b) {
        return a.sample < b.sample;
    });
    return out;
}

bool playInstrument(const model::Document& document, const model::Track& track, const model::PluginSlot& slot,
                    graph::MidiSourceNode& source, graph::Node& node) {
    if (slot.bypass || document.slotsOnTrack(track.id).front()->id != slot.id) {
        return false;
    }
    auto* const plugin = dynamic_cast<graph::PluginNode*>(&node);
    if (plugin == nullptr || !plugin->setMidiSource(source)) {
        return false;
    }
    source.setEvents(flattenMidi(document, track));
    return true;
}

std::int64_t documentEnd(const model::Document& document) {
    std::int64_t end = 0;
    for (const FlatTrack& track : flattenClips(document)) {
        for (const FlatClip& clip : track.clips) {
            end = std::max(end, clip.timelineStart + clip.length);
        }
    }
    const time::TempoMap tempo(document.root().tempo);
    for (const model::MidiClip* clip : document.allMidiClips()) {
        const time::MusicTime clipEnd{clip->position.ticks + clip->length};
        end = std::max(end, tempo.toAudio(clipEnd, document.root().sampleRate).samples);
    }
    return end;
}

std::unique_ptr<graph::PreparedGraph> compileDocument(const model::Document& document, const MediaLibrary& library,
                                                      int maxBlockFrames, const PluginNodeSource* plugins) {
    GraphBuilder builder;
    const NodeId master = builder.add(std::make_unique<BusNode>(2), "master");
    const std::vector<FlatTrack> flatTracks = flattenClips(document);
    const std::map<std::string, TargetCurves> automation = flattenAutomation(document);
    std::map<std::string, TrackTaps> taps;
    std::map<std::string, NodeId> slotNodes;  // every slot's node, for the key edges (m6c-sidechain)
    for (const FlatTrack& flat : flatTracks) {
        const model::Track& track = *flat.track;
        std::vector<ClipPlayerNode::Clip> clips;
        for (const FlatClip& clip : flat.clips) {
            if (clip.muted) {
                continue;  // m6a-engine-clip-mute: before the media lookup
            }
            const auto found = library.media.find(clip.media->contentHash);
            if (found == library.media.end()) {
                throw EngineError("media_missing", "media " + clip.media->id + " is not loaded");
            }
            clips.push_back(ClipPlayerNode::Clip{clip.timelineStart, clip.sourceStart, clip.length, clip.gain,
                                                 found->second, clip.fade});
        }
        // An instrument track has no audio clips: its first slot plays its MIDI clips.
        graph::MidiSourceNode* midi = nullptr;
        NodeId player = 0;
        if (track.kind == model::TrackKind::instrument) {
            auto source = std::make_unique<graph::MidiSourceNode>(track.channels);
            midi = source.get();
            player = builder.add(std::move(source), track.id + ".midi");
        } else {
            player = builder.add(std::make_unique<ClipPlayerNode>(track.channels, std::move(clips)), track.id + ".clips");
        }
        const VcaState vca = vcaState(document, "track:" + track.id);
        const NodeId fader = builder.add(
            std::make_unique<TrackFaderNode>(track.channels, track.gain.milliDb, track.pan, track.mute,
                                             flat.soloSilenced, faderLanes(automation, "track:" + track.id),
                                             vca.gainMilliDb, vca.mute),
            track.id + ".fader");
        // The inserts between player and fader; a slot without a node passes through.
        NodeId previous = player;
        if (plugins != nullptr) {
            for (const model::PluginSlot* slot : document.slotsOnTrack(track.id)) {
                if (auto node = plugins->lanedPluginNode(*slot, track.channels, slotLanes(automation, slot->id))) {
                    if (midi != nullptr) {
                        playInstrument(document, track, *slot, *midi, *node);
                    }
                    const NodeId insert = builder.add(std::move(node), track.id + ".insert." + slot->id);
                    slotNodes.emplace(slot->id, insert);
                    builder.connect(previous, insert);
                    previous = insert;
                }
            }
        }
        builder.connect(previous, fader);
        taps.emplace(track.id, TrackTaps{previous, fader, std::nullopt});  // offline: no monitor
    }
    // Buses, sends and each track's output (m5b-engine-buses-sends); a document
    // without buses connects every fader to the master, as before.
    MixHooks hooks;
    hooks.insert = [&slotNodes](const model::PluginSlot& slot, NodeId node) { slotNodes.emplace(slot.id, node); };
    const MixWiring wiring = wireMix(builder, document, master, flatTracks, taps, plugins, hooks);
    // The master's inserts and fader on the sum (m5b-engine-master,
    // m6c-engine-master-channel; spec, "Master path"): the realtime graph's nodes.
    builder.setOutput(wireMaster(builder, document, master, plugins, automation, hooks.insert));
    // Each keyed slot's key edge from its source's post-fader signal (m6c-sidechain).
    wireSidechains(builder, document, slotNodes, taps, wiring);
    return std::move(builder).compile(maxBlockFrames);
}

media::AudioBuffer renderOffline(const model::Document& document, const MediaLibrary& library,
                                 const RenderOptions& options, const PluginNodeSource* plugins) {
    if (options.start < 0 || options.blockFrames <= 0 || options.frames < -1) {
        throw EngineError("invalid_render_range", "the render range or block size is invalid");
    }
    const std::int64_t frames =
        options.frames >= 0 ? options.frames : std::max<std::int64_t>(0, documentEnd(document) - options.start);

    auto graph = compileDocument(document, library, options.blockFrames, plugins);
    return renderGraph(*graph, options.start, frames, document.root().sampleRate);
}

media::AudioBuffer renderGraph(graph::PreparedGraph& prepared, std::int64_t start, std::int64_t frames,
                               std::int64_t sampleRate) {
    const std::int64_t latency = prepared.totalLatency();
    const int block = prepared.maxBlockFrames();
    const int channels = prepared.outputChannels();

    media::AudioBuffer out;
    out.info = media::AudioInfo{channels, sampleRate, frames};
    out.samples.assign(static_cast<std::size_t>(frames * channels), 0.0f);

    // Process latency extra frames and drop the first `latency` outputs, so the
    // output frame i is the timeline sample start + i.
    const std::int64_t total = frames + latency;
    for (std::int64_t done = 0; done < total; done += block) {
        const int n = static_cast<int>(std::min<std::int64_t>(block, total - done));
        prepared.process(graph::ProcessContext{start + done, n});
        const auto& view = prepared.output();
        for (int i = 0; i < n; ++i) {
            const std::int64_t index = done + i - latency;
            if (index < 0) {
                continue;
            }
            for (int c = 0; c < channels; ++c) {
                out.samples[static_cast<std::size_t>(index * channels + c)] = view.channel(c)[i];
            }
        }
    }
    return out;
}

}  // namespace siann::engine
