import { randomInt } from "crypto";

/**
 * Guidance appended to every AI quiz prompt so the correct option is not
 * identifiable by length or position.
 */
export const QUIZ_OPTION_RULES = `
Option rules (strict):
- Provide exactly 4 options per question.
- The correct option must NOT be the longest option. Write all four options with similar length and detail (within roughly 20% of each other in characters/words). Over the full set of questions, the correct option should be the longest only about as often as any distractor.
- Distractors must be plausible, specific, and written in the same style, grammar and level of detail as the correct option. Do not pad the correct option with extra qualifiers or explanation.
- Do not use "All of the above", "None of the above", or "Both A and B".
- Do not prefix options with letters or numbers (no "A)", "B.", "1." etc).
- "answer" must be the exact text of one of the options.
- Vary which position holds the correct option across questions.`;

const LETTER_INDEX: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5 };

const stripLabel = (value: string) =>
  value.replace(/^\s*(?:\(?[A-Fa-f]\)|[A-Fa-f][.):]|\d+[.)])\s+/, "").trim();

const norm = (value: string) => stripLabel(value).toLowerCase().replace(/\s+/g, " ");

const shuffleInPlace = <T>(arr: T[]) => {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

/**
 * Shuffles options so the correct answer lands in a random position (A-D) and
 * returns the answer as the exact text of the matching option.
 *
 * If the answer cannot be matched to an option, options are left untouched.
 */
export const randomizeQuizOptions = (
  options: string[],
  answer: string
): { objectives: string[]; answer: string } => {
  const cleaned = options.map((o) => stripLabel(String(o)));
  const rawAnswer = String(answer || "").trim();

  let correctIdx = cleaned.findIndex((o) => norm(o) === norm(rawAnswer));

  if (correctIdx < 0) {
    const letter = rawAnswer.replace(/[^A-Fa-f]/g, "").toUpperCase();
    if (rawAnswer.length <= 3 && letter.length === 1 && LETTER_INDEX[letter] < cleaned.length) {
      correctIdx = LETTER_INDEX[letter];
    }
  }

  if (correctIdx < 0) {
    return { objectives: cleaned, answer: rawAnswer };
  }

  const correctText = cleaned[correctIdx];
  const shuffled = shuffleInPlace([...cleaned]);

  return { objectives: shuffled, answer: correctText };
};
