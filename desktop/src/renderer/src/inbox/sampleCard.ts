import en from "@design/fixtures/approval.en.json";
import zh from "@design/fixtures/approval.json";
export function sampleCard(lang: string) {
  const cards = lang === "zh" ? zh : en;
  const name = new URLSearchParams(location.search).get("card");
  return name && Object.hasOwn(cards, name) ? cards[name as keyof typeof en] : cards.send;
}
