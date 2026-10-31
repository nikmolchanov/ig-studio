// Russian words that change with a number.

/** The form of a word for `n`: one (1, 21), few (2–4, 22–24) or many (5–20, 25…). */
export function plural(n: number, one: string, few: string, many: string): string {
  const [tens, units] = [n % 100, n % 10];
  if (units === 1 && tens !== 11) return one;
  return units >= 2 && units <= 4 && (tens < 12 || tens > 14) ? few : many;
}
