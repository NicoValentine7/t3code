const protectedSpans =
  /\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\x60\n]*(?:\x60|(?=\n|$))|「[^」]*(?:」|$)|『[^』]*(?:』|$)|“[^”]*(?:”|$)|"[^"\n]*(?:"|(?=\n|$))/gu;

const edits: ReadonlyArray<readonly [RegExp, string]> = [
  [/とかさ。[\p{Zs}\t]*(?:あ[、，][\p{Zs}\t]*)?(?=もし|例えば|ちなみに)/gu, "とか、"],
  [
    /([\p{L}\p{N}])。[\p{Zs}\t]*(?=が(?:まず|必要|重要|本題|前提)|を(?:まず|先に)|に(?:ついて|関して)|と(?:いう|いった))/gu,
    "$1",
  ],
  [
    /(^|[。！？\n、，])[\p{Zs}\t]*(?:(?:え[ー〜]+と?|えっと|ええと|あの[ー〜]+|その[ー〜]+|うーん|なんか|まあ)[、，][\p{Zs}\t]*)+/gu,
    "$1",
  ],
  [/(^|[。！？\n])[\p{Zs}\t]*あ[、，][\p{Zs}\t]*(?=もし|例えば|ちなみに)/gu, "$1"],
  [
    /([一-龯ァ-ヺA-Za-z]{1,16})として[、，]?[\p{Zs}\t]*\1(?:とい[うっ]か|と言うか)[、，]?[\p{Zs}\t]*(?=[一-龯ァ-ヺA-Za-z]{1,16}として)/gu,
    "",
  ],
  [/([一-龯ァ-ヺA-Za-z]{2,16})(について|として|に対して)[、，][\p{Zs}\t]*\1\2/gu, "$1$2"],
  [/モデルがたあ推論が/gu, "推論が"],
  [
    /(^|[。！？\n])[\p{Zs}\t]*[月火水木金土日]曜日に(?:しよう|しましょう)[、，。][\p{Zs}\t]*いや[、，]?[\p{Zs}\t]*待って[、，]?[\p{Zs}\t]*([月火水木金土日]曜日で)(?=[。！？\n]|[\p{Zs}\t]*$)/gu,
    "$1$2",
  ],
];

const numberedItem =
  /^([1-9１-９一二三四五六七八九])つ目[は、，：:][\p{Zs}\t]*([^。！？\n]+[！？]?)$/u;
const ordinals = ["一二三四五六七八九", "１２３４５６７８９", "123456789"];

function formatList(text: string): string {
  const items = text.split("。");
  if (items.at(-1) === "") items.pop();
  if (items.length < 2 || items.length > 9) return text;

  const lines: string[] = [];
  for (const [index, item] of items.entries()) {
    const match = numberedItem.exec(item.replace(/^[\p{Zs}\t]+|[\p{Zs}\t]+$/gu, ""));
    if (!match || !ordinals.some((sequence) => sequence[index] === match[1])) return text;
    lines.push(`${index + 1}. ${match[2]}`);
  }
  return lines.join("\n");
}

export function cleanJapaneseSpeech(transcript: string): string {
  if (transcript.length > 16_384) return transcript;

  let result = "";
  let cursor = 0;
  for (const span of transcript.matchAll(protectedSpans)) {
    result += editProse(transcript.slice(cursor, span.index)) + span[0];
    cursor = span.index + span[0].length;
  }
  result += editProse(transcript.slice(cursor));
  if (cursor === 0) result = formatList(result);
  return result.trim() === "" ? transcript : result;
}

function editProse(text: string): string {
  for (const [pattern, replacement] of edits) text = text.replace(pattern, replacement);
  return text;
}
