// Words in text: Russian forms that change with a number, and comparing what was said.

/** The form of a word for `n`: one (1, 21), few (2–4, 22–24) or many (5–20, 25…). */
export function plural(n: number, one: string, few: string, many: string): string {
  const [tens, units] = [n % 100, n % 10];
  if (units === 1 && tens !== 11) return one;
  return units >= 2 && units <= 4 && (tens < 12 || tens > 14) ? few : many;
}

/** Lower case, ё as е, words only: "Гайд!!" and "гайд" are the same word. */
export const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replaceAll("ё", "е")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Whether any of the phrases appears in the text as whole words, a phrase as consecutive words. */
export function matches(text: string, phrases: string[]): boolean {
  const said = ` ${words(text).join(" ")} `;
  return phrases.some((k) => {
    const phrase = words(k).join(" ");
    return phrase !== "" && said.includes(` ${phrase} `);
  });
}
