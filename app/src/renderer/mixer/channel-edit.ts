// The e button of a track strip and of the Inspector (m5b-ui-editor-channel;
// UI redesign 3.4, 10.11): Cubase's Edit Channel Settings, which in SIANN is
// the Channel zone. It is lit while the zone is shown and shows this track
// (the app's primary selected track); pressed lit, it hides the zone; pressed
// otherwise, it selects the track (alone) and shows the zone. It needs no
// engine method, so it is never absent on a track strip. Pure.
//
// The zone has a subject (m6c-ui-master-channel; 3.4, "The Channel zone has a
// subject"; 10.11, 28): the primary selected track, or the master. The
// master's e shows the master without touching the track selection and is lit
// while the zone shows it; pressed lit it hides the zone and the subject goes
// back to the track. No track's e is lit while the subject is the master, and
// a track's e then moves the zone to its track. Hidden any other way (a key,
// the top bar's zone button, a window too small for it), the zone gives the
// subject back to the track too, so zone.channel.toggle opens on the track.

export type ChannelSubject = 'track' | 'master';

export interface ChannelEdit {
  // The strip's track, or the Inspector's selected track (null: none).
  readonly trackId: string | null;
  // The primary selected track, which the Channel zone shows.
  readonly selectedTrackId: string | null;
  readonly channelVisible: boolean;
  // What the zone shows (the track when absent).
  readonly subject?: ChannelSubject;
}

export function channelLit({ trackId, selectedTrackId, channelVisible, subject = 'track' }: ChannelEdit): boolean {
  return trackId !== null && subject === 'track' && channelVisible && selectedTrackId === trackId;
}

// What a press does: the track to select (null: the selection stays), whether
// the zone is shown or hidden, and its subject after; null when there is no track.
export function editChannel(edit: ChannelEdit): { readonly select: string | null; readonly zone: 'show' | 'hide'; readonly subject: 'track' } | null {
  if (edit.trackId === null) return null;
  if (channelLit(edit)) return { select: null, zone: 'hide', subject: 'track' };
  return { select: edit.trackId, zone: 'show', subject: 'track' };
}

export interface MasterEdit {
  readonly subject: ChannelSubject;
  readonly channelVisible: boolean;
}

export function masterLit({ subject, channelVisible }: MasterEdit): boolean {
  return subject === 'master' && channelVisible;
}

// The master's e: show the zone on the master, or, lit, hide it and give the
// subject back to the selected track. The track selection never changes.
export function editMaster(edit: MasterEdit): { readonly zone: 'show' | 'hide'; readonly subject: ChannelSubject } {
  if (masterLit(edit)) return { zone: 'hide', subject: 'track' };
  return { zone: 'show', subject: 'master' };
}

// The subject once the zone's visibility is known: a hidden zone shows nothing,
// and the next time it is shown it shows the selected track.
export function channelSubject({ subject, channelVisible }: MasterEdit): ChannelSubject {
  return channelVisible ? subject : 'track';
}
