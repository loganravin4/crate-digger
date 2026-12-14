// Words in song titles, for word and theme prompts. Shared by the judge and the generator, so the
// list a prompt is built from and the rule a guess is judged by can't drift apart.

const EDGE = "[^\\p{L}\\p{N}]";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "#" in a theme's word list stands for any number written in digits: "7 Rings", "24/7", "22". */
export const ANY_NUMBER = "#";

/** The word as a whole word, case and accents aside: "Heartless" doesn't have "heart" in it. */
export const hasWord = (title: string, word: string) =>
  new RegExp(`(^|${EDGE})${word === ANY_NUMBER ? "\\d+" : escape(word)}($|${EDGE})`, "iu").test(title.normalize("NFKC"));

/** The first of the words the title has, or null. */
export const findWord = (title: string, words: readonly string[]): string | null => words.find((w) => hasWord(title, w)) ?? null;
