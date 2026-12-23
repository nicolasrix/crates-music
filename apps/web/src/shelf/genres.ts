// Tags in a real library spell the same genre many ways ("Hip-Hop", "Hip Hop
// Rap", "Rap & Hip-Hop") and in several languages. The genre shelf files them
// under a short list of families instead of one shelf per spelling.

export const OTHER_GENRE = "other";

// First match wins, so the more specific families come first: "pop punk" is
// punk, "funk rock" is rock, "synthpop" is electronic.
const FAMILIES: readonly [name: string, pattern: RegExp][] = [
  ["soundtracks", /soundtrack|bandes originales|\bgames?\b|\bscore\b|musical/],
  ["reggae", /reggae|\bdub\b|dance ?hall|\bska\b/],
  ["hip-hop", /\bhip.?hop|\brap\b|grime|gangsta|\btrap\b|west coast|east coast/],
  ["punk", /punk/],
  ["metal", /metal|hard ?rock|hardcore/],
  ["electronic", /electr|\bdance\b|house|techno|trance|trip.?hop|drum|downtempo|ambient|synth|\bidm\b/],
  ["jazz", /jazz|big band|swing|bebop|bossa/],
  ["alternative", /altern|\balt\b|indie|\bind[eé]|grunge|new wave|garage|shoegaze|dream pop/],
  ["rock", /rock/],
  ["funk and soul", /funk|soul|r ?(&|n|and) ?b\b|disco|motown/],
  ["pop", /pop/],
  ["folk", /folk|country|songwriter|bluegrass|americana/],
  ["blues", /blues/],
  ["classical", /classic|opera|baroque/],
  ["world", /world|latin|afro|international|brazil/],
];

export function genreFamily(tag: string | undefined): string {
  const t = (tag ?? "").toLowerCase();
  return FAMILIES.find(([, pattern]) => pattern.test(t))?.[0] ?? OTHER_GENRE;
}
