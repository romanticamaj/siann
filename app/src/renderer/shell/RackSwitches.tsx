// The rack switches at the end of the lower zone's tab row (mixer-racks;
// m5b-ui-inserts-master, m5c-ui-mixconsole; UI redesign 3.4, 11.1 "MixConsole
// strips"; the mix-ai mockup's mixconsole-a): the visible label (.seglab,
// racks.label), which names the group, and the shared segmented control
// (.seg) with Routing, Inserts and Sends, each with its pressed state. Up to
// two are lit (racks.shown in siann.layout.v1; a third lit drops the earliest,
// a lit one pressed goes off: shell/layout.ts). A switch is rendered only where
// its rack can be (mixer/routing.ts); with none the group is not in the DOM.

import { useT, type MessageKey } from '../i18n/t';
import type { RackAvailability } from '../mixer/routing';
import { RACKS, type Rack } from './layout';

const RACK_LABELS: Readonly<Record<Rack, MessageKey>> = { routing: 'racks.routing', inserts: 'racks.inserts', sends: 'racks.sends' };
const LABEL_ID = 'mixer-racks-label';

export interface RackSwitchesProps {
  readonly shown: readonly Rack[];
  readonly available: RackAvailability;
  readonly onPress: (rack: Rack) => void;
}

export function RackSwitches({ shown, available, onPress }: RackSwitchesProps) {
  const t = useT();
  const switches = RACKS.filter((rack) => available[rack]);
  if (switches.length === 0) return null;
  return (
    <span className="mixer-racks" data-part="mixer-racks" role="group" aria-labelledby={LABEL_ID}>
      <span className="seglab" id={LABEL_ID}>
        {t('racks.label')}
      </span>
      <div className="seg">
        {switches.map((rack) => (
          <button key={rack} type="button" data-r={rack} data-testid={`rack-${rack}`} aria-pressed={shown.includes(rack)} onClick={() => onPress(rack)}>
            {t(RACK_LABELS[rack])}
          </button>
        ))}
      </div>
    </span>
  );
}
