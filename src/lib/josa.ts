const PAIRS: [pattern: string, withFinal: string, withoutFinal: string][] = [
  ["을(를)", "을", "를"],
  ["를(을)", "을", "를"],
  ["이(가)", "이", "가"],
  ["가(이)", "이", "가"],
  ["은(는)", "은", "는"],
  ["는(은)", "은", "는"],
  ["과(와)", "과", "와"],
  ["와(과)", "과", "와"],
  ["아(야)", "아", "야"],
  ["이어(여)", "이어", "여"],
  ["이에요(예요)", "이에요", "예요"],
  ["(이)", "이", ""],
  ["(으)로", "으로", "로"],
];

const DIGIT_FINAL = [true, true, false, true, false, false, true, true, true, false];
const DIGIT_RIEUL = [false, true, false, false, false, false, false, true, true, false];
const SKIPPED = /[\s)\]}'"’”>»]/;

type Ending = { final: boolean; rieul: boolean } | null;

function ending(text: string, end: number): Ending {
  let at = end - 1;
  while (at >= 0 && SKIPPED.test(text[at])) at--;
  if (at < 0) return null;
  const ch = text[at];
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const final = (code - 0xac00) % 28;
    return { final: final !== 0, rieul: final === 8 };
  }
  if (ch >= "0" && ch <= "9") return { final: DIGIT_FINAL[+ch], rieul: DIGIT_RIEUL[+ch] };
  const low = ch.toLowerCase();
  if (low >= "a" && low <= "z") {
    if ("mnlbckp".includes(low) || (low === "g" && text[at - 1]?.toLowerCase() === "n")) return { final: true, rieul: low === "l" };
    return { final: false, rieul: false };
  }
  return null;
}

const ESCAPED = PAIRS.map(([pattern]) => pattern.replace(/[()]/g, "\\$&")).join("|");
const FINDER = new RegExp(`( ?)(${ESCAPED})`, "g");

export function fixJosa(text: string): string {
  if (!text.includes("(")) return text;
  return text.replace(FINDER, (whole, space: string, pattern: string, offset: number) => {
    const pair = PAIRS.find((one) => one[0] === pattern);
    if (!pair) return whole;
    const before = ending(text, offset);
    if (!before) return whole;
    void space;
    if (pattern === "(으)로") return before.final && !before.rieul ? "으로" : "로";
    return before.final ? pair[1] : pair[2];
  });
}
