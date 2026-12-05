// The tools of the event display (UI redesign spec 3.2, "Tools") and F9 / F10
// (m6a-ui-tools; "Previous and next tool"): one active tool, chosen on the
// number row. P1-8 has 1 Object Selection and 3 Split; m5b-ui-edit-more 4
// Glue and 5 Erase; m6a-ui-tools 2 Range Selection, 6 Zoom, 7 Mute and 9
// Play. 8 Draw is m6a-ui-automation's and not a tool yet. Framework-free.

export type Tool = 'select' | 'range' | 'split' | 'glue' | 'erase' | 'zoom' | 'mute' | 'play';

// The toolbar's order, by the mockup's tool() numbers.
export const TOOL_ORDER: readonly Tool[] = ['select', 'range', 'split', 'glue', 'erase', 'zoom', 'mute', 'play'];

function step(current: Tool, usable: (tool: Tool) => boolean, direction: 1 | -1): Tool {
  const count = TOOL_ORDER.length;
  const from = Math.max(0, TOOL_ORDER.indexOf(current));
  for (let i = 1; i < count; i += 1) {
    const tool = TOOL_ORDER[(from + direction * i + count * 2) % count]!;
    if (usable(tool)) return tool;
  }
  return current;
}

// F10: the next tool this engine renders and that is enabled now, wrapping;
// the current tool when no other is.
export function nextTool(current: Tool, usable: (tool: Tool) => boolean): Tool {
  return step(current, usable, 1);
}

// F9: the previous one, wrapping.
export function previousTool(current: Tool, usable: (tool: Tool) => boolean): Tool {
  return step(current, usable, -1);
}
