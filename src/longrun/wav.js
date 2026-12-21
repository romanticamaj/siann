'use strict';

// Reads what the long recording run needs of a take's WAV file (m6b-hour-run): the
// sizes of a RIFF or RF64 header (EBU Tech 3306; a take past 4 GiB keeps its sizes in
// ds64) and single frames. The file is never read whole.

const fs = require('node:fs');

const SEE_DS64 = 0xffffffff;

function readAt(fd, position, length) {
  const bytes = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const read = fs.readSync(fd, bytes, done, length - done, position + done);
    if (read === 0) break;
    done += read;
  }
  return bytes.subarray(0, done);
}

function withFile(file, fn) {
  const fd = fs.openSync(file, 'r');
  try {
    return fn(fd, fs.fstatSync(fd).size);
  } finally {
    fs.closeSync(fd);
  }
}

// {container, channels, sampleRate, blockAlign, dataOffset, claimedFrames, frames}:
// claimedFrames is what the header says, frames the whole ones the file holds too.
function parseHeader(fd, size, file) {
  const head = readAt(fd, 0, 12);
  const container = head.toString('latin1', 0, 4);
  if (head.length < 12 || !['RIFF', 'RF64'].includes(container) || head.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error(`${file} is not a WAV file`);
  }
  let format = null;
  let largeData = null;
  let at = 12;
  while (at + 8 <= size) {
    const chunk = readAt(fd, at, 8);
    const id = chunk.toString('latin1', 0, 4);
    const length = chunk.readUInt32LE(4);
    if (id === 'ds64') {
      largeData = Number(readAt(fd, at + 8, 16).readBigUInt64LE(8));
    } else if (id === 'fmt ') {
      const fmt = readAt(fd, at + 8, 16);
      format = { channels: fmt.readUInt16LE(2), sampleRate: fmt.readUInt32LE(4), blockAlign: fmt.readUInt16LE(12) };
    } else if (id === 'data') {
      if (!format || format.blockAlign === 0) break;
      const claimed = container === 'RF64' && length === SEE_DS64 ? largeData : length;
      if (claimed === null) break;
      const dataOffset = at + 8;
      return { container, ...format, dataOffset, claimedFrames: Math.floor(claimed / format.blockAlign),
        frames: Math.floor(Math.min(claimed, size - dataOffset) / format.blockAlign) };
    }
    at += 8 + length + (length % 2);
  }
  throw new Error(`${file} has no complete WAV header`);
}

function readWavInfo(file) {
  return withFile(file, (fd, size) => parseHeader(fd, size, file));
}

// Throws unless the file holds every frame up to each end in `ends` (frame counts)
// and the last frame before each can be read.
function checkReadable(file, ends) {
  withFile(file, (fd, size) => {
    const info = parseHeader(fd, size, file);
    for (const end of ends) {
      if (info.frames < end) throw new Error(`${file} holds ${info.frames} frames, its clips need ${end}`);
      const last = readAt(fd, info.dataOffset + (end - 1) * info.blockAlign, info.blockAlign);
      if (last.length !== info.blockAlign) throw new Error(`${file}: frame ${end - 1} cannot be read`);
    }
  });
}

module.exports = { checkReadable, readWavInfo };
