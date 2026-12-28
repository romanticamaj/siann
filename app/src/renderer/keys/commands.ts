// Key commands (UI redesign spec 3.6): every command has an id; a preset is a
// table from chords to command ids per scope (preset-cubase.ts), and the
// dispatcher sends a key to the focused zone first, then to the window. The
// registry holds who handles each command id; menus, tooltips and the future
// key-command editor read the same ids.
//
// Scopes: 'window' (everywhere), or one zone ('project', 'left', 'lower',
// 'right', and the Channel zone 'channel' of m5b-ui-editor-channel), which
// fires only while that zone has the focus frame.

export const SCOPES = ['window', 'project', 'left', 'lower', 'right', 'channel'] as const;
export type Scope = (typeof SCOPES)[number];
export type ZoneScope = Exclude<Scope, 'window'>;

export const COMMAND_IDS = [
  // Zones (spec 2.1). The project zone has none: it is never hidden.
  'zone.left.toggle',
  'zone.lower.toggle',
  'zone.lower.mixconsole',
  'zone.right.toggle',
  'zone.right.plans',
  // The Channel zone, the focused zone's tabs and the lower zone's Editor tab
  // (m5b-ui-editor-channel; spec 2.1, 3.6): show or hide the Channel zone,
  // step to the next and the previous tab, and show the selected clip in the
  // sample editor (a double-click on its body, or Return on the project zone).
  'zone.channel.toggle',
  'zone.tab.next',
  'zone.tab.prev',
  'editor.open',
  // The focus frame (spec 2.1, "Keyboard focus is per zone"; zone-focus.ts):
  // Tab and Shift+Tab, F6 and Shift+F6, Enter into a zone, Escape out of a control.
  'focus.next',
  'focus.prev',
  'focus.nextZone',
  'focus.prevZone',
  'focus.enterZone',
  'focus.zoneRoot',
  // The project zone's edits (moved from the timeline's own key listener).
  'edit.delete',
  'edit.cancel',
  // The event display's zoom (m5-ui-arrange; spec 3.2): horizontal zoom in
  // and out, track heights taller and shorter, Zoom Full.
  'view.zoomIn',
  'view.zoomOut',
  'view.tracksTaller',
  'view.tracksShorter',
  'view.zoomFull',
  // The track list (spec 3.3).
  'track.add',
  // The transport and the position display (m5-ui-transport; spec 3.1):
  // start/stop, start, stop, go to the project start, exchange the display's
  // primary and secondary format, type a position; undo and redo (spec 3.2);
  // auto-scroll on and off.
  'transport.toggle',
  'transport.start',
  'transport.stop',
  'transport.toStart',
  'transport.exchangeFormats',
  'transport.enterPosition',
  'edit.undo',
  'edit.redo',
  'view.autoScroll',
  // Editing by Cubase's gestures (m5-ui-edit-basics; spec 3.1, 3.2, 3.3):
  // the tools, split at the cursor, duplicate, snap, select all, locating
  // the selection and the clips, zoom to the selection and to the clip, and
  // M, S and removal of the selected tracks.
  'tool.select',
  'tool.split',
  'edit.splitAtCursor',
  'edit.duplicate',
  'edit.snapToggle',
  'edit.selectAll',
  'transport.locateSelection',
  'transport.locateNextClip',
  'transport.locatePreviousClip',
  'view.zoomSelection',
  'view.zoomEvent',
  'track.muteSelected',
  'track.soloSelected',
  'track.removeSelected',
  // The selected track (m5c-ui-add-track; spec 11.1): its name edited in its
  // header, and a copy below it.
  'track.rename',
  'track.duplicate',
  // Locators, cycle and metronome (m5-ui-loop-click; spec 3.1, 3.2): cycle on
  // and off, the metronome on and off, the locators to the selection, Loop
  // Selection, the cursor to the left and the right locator, and the left
  // and the right locator to the cursor.
  'transport.cycleToggle',
  'transport.metronomeToggle',
  'transport.locatorsToSelection',
  'transport.loopSelection',
  'transport.toLeftLocator',
  'transport.toRightLocator',
  'transport.setLeftLocator',
  'transport.setRightLocator',
  // The Media tab (m5b-ui-media; UR-5, spec 10.8, 1), which replaced the
  // Pool: Cubase's Open Pool key opens it.
  'media.open',
  // The Media tab's Insert at cursor and Rename (Enter and F2 in the right
  // zone, while a row is selected) and Import Audio Files... (no key, from
  // the Project menu) (m5c-ui-media-meter; spec 11.1).
  'media.insert',
  'media.rename',
  'media.import',
  // Projects and audio setup (m5b-ui-project; spec 3.6, UR-4): New Project,
  // Open and Save on Cubase's keys; Studio Setup and the ten Open Recent
  // entries without a key, from the application menu. New, Open and the
  // recent entries need the shell and exist only with its preload bridge.
  'project.new',
  'project.open',
  'project.save',
  'project.openRecent.1',
  'project.openRecent.2',
  'project.openRecent.3',
  'project.openRecent.4',
  'project.openRecent.5',
  'project.openRecent.6',
  'project.openRecent.7',
  'project.openRecent.8',
  'project.openRecent.9',
  'project.openRecent.10',
  'studio.setup',
  // The plan review (m5b-ui-ghosts; spec 4.2): the proposal pill's toggle, the ghosts on and off.
  'plans.toggleGhosts',
  // The rest of Cubase's editing (m5b-ui-edit-more; spec 3.2, 3.6): the Glue
  // and Erase tools, Glue (unbound, as in Cubase: the Glue tool and the Edit
  // menu reach it), cut, copy, paste at the cursor and at the origin, Repeat,
  // the nudges of the position, the start and the end, and Select None.
  'tool.glue',
  'tool.erase',
  'edit.glue',
  'edit.cut',
  'edit.copy',
  'edit.paste',
  'edit.pasteAtOrigin',
  'edit.repeat',
  'edit.nudgeLeft',
  'edit.nudgeRight',
  'edit.nudgeStartLeft',
  'edit.nudgeStartRight',
  'edit.nudgeEndLeft',
  'edit.nudgeEndRight',
  'edit.selectNone',
  // The audition (m5b-ui-audition; spec 4.3, 3.6): hear the other side while
  // a plan is auditioned, and run the selected plan's primary action.
  'audition.flip',
  'plans.primary',
  // Step by step through the selected plan, and stopping a preview
  // (m5c-ui-plans; spec 3.6, 11.1): the right zone's Alt+Down, Alt+Up, Escape.
  'plans.stepNext',
  'plans.stepPrev',
  'plans.stopListening',
  'track.recordEnable',
  'transport.record',
  'transport.punchIn',
  'transport.punchOut',
  // Add Bus and Remove Bus (m5b-ui-sends-buses; spec 3.6): unbound, as in
  // Cubase, and reached from the application menu's Studio menu.
  'mixer.bus.add',
  'mixer.bus.remove',
  // The marker track (m5b-ui-markers; spec 3.1, 3.6, UR-9): add a position
  // marker at the cursor, go to position markers 3 to 9, the next and the
  // previous marker.
  'marker.insert',
  // Add Cycle Marker (m5c-ui-toolbar-ruler; spec 3.6): a cycle marker over
  // the locators, unbound as in Cubase; the Project menu and the marker head.
  'marker.addCycle',
  'marker.goTo3',
  'marker.goTo4',
  'marker.goTo5',
  'marker.goTo6',
  'marker.goTo7',
  'marker.goTo8',
  'marker.goTo9',
  'marker.next',
  'marker.previous',
  // The rest of Cubase's transport keys and the Key Commands list
  // (m5b-ui-keymap; spec 3.1, 3.6, UR-11): rewind and forward a bar, nudge
  // the cursor a grid step, type the tempo; Help > Key Commands, unbound.
  'transport.rewind',
  'transport.forward',
  'transport.nudgeCursorLeft',
  'transport.nudgeCursorRight',
  'transport.enterTempo',
  'help.keyCommands',
  // The rest of the toolbox (m6a-ui-tools; spec 3.2, 3.6): the Range
  // Selection, Zoom, Mute and Play tools, the previous and the next tool,
  // Mute / Unmute / Toggle Mute of the selected clips, and the range
  // operations (Crop unbound, as Cubase's Crop Range: Edit > Crop reaches it).
  'tool.range',
  'tool.zoom',
  'tool.mute',
  // The Draw tool (m6a-ui-automation; 8 on the number row).
  'tool.draw',
  'tool.play',
  'tool.previous',
  'tool.next',
  'edit.muteClips',
  'edit.unmuteClips',
  'edit.toggleMuteClips',
  'edit.splitRange',
  'edit.cutTime',
  'edit.deleteTime',
  'edit.insertSilence',
  'edit.crop',
  // The previous and the next take (m6b-ui-take-lanes; spec 3.5 (c), 3.6).
  'take.previous',
  'take.next',
  // Export Audio Mixdown, Rename Project and Show in File Manager
  // (m5c-ui-export; spec 11.1): no key, reached from the File menu.
  'project.exportAudio',
  'project.rename',
  'project.showInFolder',
  // Close Project (m5c-ui-start-projects; spec 11.1): no key, reached from
  // the File menu and the project menu.
  'project.close',
] as const;
export type CommandId = (typeof COMMAND_IDS)[number];

export interface Binding {
  readonly chord: string;
  readonly commandId: CommandId;
  readonly scope: Scope;
}

// What ran the command, when a key did: whether the keydown is a repeat of a
// held key (KeyboardEvent.repeat). Absent for a menu or a button.
export interface CommandContext {
  readonly repeat: boolean;
}

// Runs a command; returns false when it did nothing (the key then keeps its default).
export type CommandHandler = (context?: CommandContext) => boolean | void;

export class CommandRegistry {
  readonly #handlers = new Map<string, CommandHandler>();

  register(scope: Scope, commandId: CommandId, handler: CommandHandler): () => void {
    const key = `${scope} ${commandId}`;
    this.#handlers.set(key, handler);
    return () => {
      if (this.#handlers.get(key) === handler) this.#handlers.delete(key);
    };
  }

  // True when a handler ran and did not decline.
  run(scope: Scope, commandId: CommandId, context?: CommandContext): boolean {
    const handler = this.#handlers.get(`${scope} ${commandId}`);
    if (!handler) return false;
    return handler(context) !== false;
  }
}
