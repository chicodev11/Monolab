/** Korean particles that depend on the word before them: "{0}을(를)" in a translation becomes "서버를" or "플러그인을"
 * once {0} is filled in. Hangul is read from its final consonant; digits and Latin letters from how they're said. */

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

// 0 영, 1 일, 2 이, 3 삼, 4 사, 5 오, 6 육, 7 칠, 8 팔, 9 구: which end on a final consonant, and which on ㄹ.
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
    // As loanwords are said: lab 랩, plugin 플러그인, Fabric 패브릭, ping 핑 end on a consonant; world 월드, Forge 포지 don't.
    if ("mnlbckp".includes(low) || (low === "g" && text[at - 1]?.toLowerCase() === "n")) return { final: true, rieul: low === "l" };
    return { final: false, rieul: false };
  }
  return null;
}

const ESCAPED = PAIRS.map(([pattern]) => pattern.replace(/[()]/g, "\\$&")).join("|");
const FINDER = new RegExp(`( ?)(${ESCAPED})`, "g");

/** Picks each particle for the word in front of it; one it can't read (after a symbol, say) stays as written. */
export function fixJosa(text: string): string {
  if (!text.includes("(")) return text;
  return text.replace(FINDER, (whole, space: string, pattern: string, offset: number) => {
    const pair = PAIRS.find((one) => one[0] === pattern);
    if (!pair) return whole;
    const before = ending(text, offset);
    if (!before) return whole;
    // A space before the particle is a leftover from "{0} 이(가)": a particle sticks to its word.
    void space;
    if (pattern === "(으)로") return before.final && !before.rieul ? "으로" : "로";
    return before.final ? pair[1] : pair[2];
  });
}
