'use strict';

// The seeded kill time of the long recording run (m6b-hour-run): splitmix64
// (Steele, Lea and Flood, 2014), so a seed gives the same time on every machine.

const MASK = (1n << 64n) - 1n;

// A generator of 64-bit BigInts from a BigInt seed.
function splitmix64(seed) {
  let state = seed & MASK;
  return () => {
    state = (state + 0x9e3779b97f4a7c15n) & MASK;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK;
    return z ^ (z >> 31n);
  };
}

// Seconds in [after, before), to the millisecond, from the seed's first value.
// Integer arithmetic keeps the last millisecond below `before`.
function killTime(seed, after, before) {
  const first = Math.ceil(after * 1000);
  const span = Math.ceil(before * 1000) - first;
  if (!(span > 0)) throw new RangeError('killTime: the range is empty');
  return (first + Number((splitmix64(seed)() * BigInt(span)) >> 64n)) / 1000;
}

module.exports = { killTime, splitmix64 };
