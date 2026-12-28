// A clip's title (m5-ui-port-arrange-canvas; UI redesign 3.0 and 10.7): the
// name of its media (media.name, in the document since
// m5b-engine-project-media), or the media id when the media has none or its
// entity is missing. An import names the media after its file, so the name
// ends in the file's extension ("kick.wav"): the title leaves an audio file's
// extension out, as Cubase's event shows the file's name without it (3.0,
// decided 2026-12-27). The clip has no name of its own (the clip half of
// E-4). The event display draws it in the clip's title strip;
// m5-ui-port-toolbar's info line reuses it. Framework-free.

import type { ClipEntity, MediaEntity } from '../model/document';
import type { T } from '../i18n/t';
import type { Snapshot } from '../model/read-model';

// The extensions of audio files, whatever their case: the formats the engine
// imports (WAV, FLAC) and the ones a renamed or later-supported file carries.
const AUDIO_EXTENSION = /\.(?:wav|wave|bwf|w64|rf64|flac|aif|aiff|aifc|caf|mp3|m4a|aac|ogg|opus)$/i;

// A media name without its audio file extension: only the last extension,
// only an audio file's ("Hook v1.2" and "notes.txt" stay), and never the
// whole name (".wav" stays).
export function withoutAudioExtension(name: string): string {
  const stem = name.replace(AUDIO_EXTENSION, '');
  return stem === '' ? name : stem;
}

export function clipTitle(snapshot: Snapshot, clip: Pick<ClipEntity, 'mediaId'>): string {
  const media = snapshot.entities[`media:${clip.mediaId}`] as MediaEntity | undefined;
  const name = media?.schema === 'siann.entity.media.v1' ? media.name : undefined;
  return name ? withoutAudioExtension(name) : clip.mediaId;
}

// A muted clip's title (m5c-ui-clips-automation; UI redesign 11.1, "The drag
// tooltip and a muted clip"; event-display-a): "<title> · Muted", in the
// clip's own title strip. An unmuted clip keeps its title.
export function mutedTitle(title: string, muted: boolean, t: T): string {
  return muted ? t('clip.muted', { title }) : title;
}
