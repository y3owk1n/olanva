// How well something found by name fits what was typed, from 0 to 1. Every word typed has to be in
// it somewhere, in any order. The start of a word counts most, and a slip in a longer one is forgiven.
const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
const wordsOf = (s: string) =>
  plain(s)
    .split(/[^\p{L}\p{N}@.+]+/u)
    .filter(Boolean);

// Whether two words are one slip apart: a letter wrong, missing, extra or swapped with the next.
function near(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return (
    x.slice(1) === y.slice(1) ||
    x.slice(1) === y ||
    x === y.slice(1) ||
    (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
  );
}

// What a word one slip away is worth. Every fit as typed is worth more.
export const SLIP = 0.3;
function one(typed: string, words: string[], all: string): number {
  let best = all.includes(typed) && typed.length > 1 ? 0.5 : 0;
  for (const w of words) {
    if (w === typed) return 1;
    if (w.startsWith(typed)) best = Math.max(best, 0.85);
    else if (typed.length > 3 && (near(typed, w) || near(typed, w.slice(0, typed.length)))) best = Math.max(best, SLIP);
  }
  return best;
}

const also_ = (s: number) => (s > SLIP ? Math.max(s * 0.7, SLIP * 1.15) : s);
export function fit(typed: string, label: string, also = ""): number {
  const q = wordsOf(typed);
  if (!q.length) return 1;
  const name = plain(label);
  if (name === plain(typed.trim())) return 1;
  const [inName, inAlso] = [wordsOf(label), wordsOf(also)];
  let sum = 0;
  for (const t of q) {
    const s = Math.max(one(t, inName, name), also_(one(t, inAlso, plain(also))));
    if (!s) return 0;
    sum += s;
  }
  return (sum / q.length) * (name.startsWith(plain(typed.trim())) ? 0.99 : 0.9);
}
