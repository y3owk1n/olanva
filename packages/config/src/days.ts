// B393: a setting that is a number of days. One that can't be read stops the start and says so, as taking it for
// another number would delete too much, or nothing ever.
const MOST = 36_500;
export function days(name: string, value: string | undefined, least: 0 | 1): number {
  const text = value?.trim();
  if (!text) return 90;
  const n = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (n >= least && n <= MOST) return n;
  throw new Error(
    `${name} is a number of days from ${least} to ${MOST}, such as 90${least ? "" : ", or 0 to keep everything"}. It is ${value}`,
  );
}
