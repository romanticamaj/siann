// The edit guard (m5b-ui-audition; UI redesign 4.5 C5): while a proposal is
// heard, structural edits are disabled, because command.execute commits onto
// main while the sound is the branch's, until it can target the branch.
// Fader and pan gestures (gesture.*) commit onto the side heard and stay;
// so do the locators, the tempo and undo / redo. One predicate and one
// table, framework-free: every control that sends a structural command, an
// import or record disables itself through them (later features too), with
// the one reason GUARD_REASON words.

export const GUARD_REASON = 'guard.structural' as const;

// True while the side heard is a proposal branch or a plan preview
// (m5c-ui-plans: "preview"), not main and not unknown.
export function structuralBlocked(heard: string | null): boolean {
  return heard !== null && heard !== 'main';
}

// Track ops sent as commands that change the structure or a value the
// engine commits onto main: add, remove, rename, mute, solo, pan and gain,
// the input, the output and the monitor (m5b-ui-recording; 10.11, 22), and
// the notes (m5b-ui-notepad; 10.11, 24), and an instrument track's MIDI input
// (m6b-midi-model).
const TRACK_OPS = new Set(['track.add', 'track.remove', 'track.rename', 'track.set_mute', 'track.set_solo', 'track.set_pan', 'track.set_gain', 'track.set_input', 'track.set_midi_input', 'track.set_output', 'track.set_monitor', 'track.set_notes']);
// An insert, its removal and its bypass (m5b-ui-inserts-master) commit onto
// main too; a plugin's editor window, the registry and an approval do not.
// A media's rename and removal (m5b-ui-media) commit onto main as
// track.rename does.
// So does the project's name (m5c-ui-export), and the master's M
// (m6c-ui-master-channel); the master fader is a gesture and stays.
const OTHER_OPS = new Set(['session.rename', 'media.import', 'media.rename', 'media.remove', 'transport.record', 'plugin.instantiate', 'plugin.insert', 'plugin.remove', 'plugin.set_bypass', 'master.set_mute']);

// Automation's lane commands (m6a-ui-automation) commit onto main: R and every
// edit of a lane. automation.arm commits nothing and stays.
const LANE_OPS = new Set(['automation.add_lane', 'automation.remove_lane', 'automation.set_points', 'automation.set_read', 'automation.write_pass']);

// Every bus and send command (m5b-ui-sends-buses; 4.5 C5; 10.11, 25) commits onto main
// too; the bus fader and the send level are gestures (gesture.*) and stay. So does
// every VCA and group command (m6c-groups-vca).
const PREFIXES = ['clip.', 'midi_clip.', 'marker.', 'bus.', 'send.', 'vca.', 'group.'];

export function isStructural(op: string): boolean {
  if (PREFIXES.some((prefix) => op.startsWith(prefix))) return true;
  return TRACK_OPS.has(op) || OTHER_OPS.has(op) || LANE_OPS.has(op);
}
