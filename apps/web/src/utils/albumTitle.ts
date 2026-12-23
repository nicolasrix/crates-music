// "Hot Space (2011 Deluxe Remaster) 1" → "Hot Space" plus the rest. Large
// type only has room for the name; the edition still matters when a library
// holds three of them, so it is split off, not dropped.

const EDITION_WORDS =
  "remaster|deluxe|edition|explicit|anniver|legacy|expanded|bonus|single|" +
  "version|remix|cd ?\\d|disc|original|mono|stereo|clean|\\bep\\b";
const BRACKETED = new RegExp(
  `\\s*[([][^()[\\]]*(?:${EDITION_WORDS})[^()[\\]]*[)\\]]`,
  "gi",
);
const DISC_NUMBER = /\s*[([]\d{1,2}[)\]]$/;
const DISC_AFTER_BRACKET = /([)\]])\s+\d$/;
const TRAILING_FORMAT = /\s+-\s+(?:single|ep)$/i;

export function splitEdition(name: string): { title: string; edition: string } {
  const title = name
    .replace(DISC_AFTER_BRACKET, "$1")
    .replace(BRACKETED, "")
    .replace(DISC_NUMBER, "")
    .replace(TRAILING_FORMAT, "")
    .trim();
  if (!title || title === name.trim()) return { title: name.trim(), edition: "" };
  const rest = name.startsWith(title) ? name.slice(title.length) : "";
  return {
    title,
    edition: rest
      .replace(/[()[\]]/g, " ")
      .replace(/^\s*-\s*/, "")
      .replace(/\s+/g, " ")
      .trim(),
  };
}
