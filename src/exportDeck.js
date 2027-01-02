const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
// A cell that starts like a formula would be run by a spreadsheet
const inert = (text) => (/^[=+\-@]/.test(text) ? `'${text}` : text);
const quoted = (text) => `"${inert(oneLine(text)).replaceAll('"', '""')}"`;
// Anki takes a quote or a # at the start of a line for its own
const html = (text) =>
  oneLine(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(/^"/, '&quot;').replace(/^#/, '&#35;');

const COLUMNS = ['hanzi', 'pinyin', 'meaning', 'sentence', 'sentenceTranslation', 'note', 'hskLevel'];

export function toCsv(cards) {
  const head = ['Chinese', 'Pinyin', 'Meaning', 'Sentence', 'Translation', 'Note', 'HSK'];
  // Excel only reads Chinese correctly with the mark in front
  return `\ufeff${[head, ...cards.map((card) => COLUMNS.map((key) => card[key]))].map((row) => row.map(quoted).join(',')).join('\r\n')}\r\n`;
}

/** Text that Anki's File > Import reads as it is: the front, the back, and a tag. */
export function toAnki(cards) {
  const rows = cards.map((card) => {
    const back = [card.pinyin, card.meaning, card.sentence, card.sentenceTranslation].map(html).filter(Boolean).join('<br>');
    return [html(card.hanzi), back, card.hskLevel ? `dramaclip hsk${card.hskLevel}` : 'dramaclip'].join('\t');
  });
  return ['#separator:tab', '#html:true', '#columns:Front\tBack\tTags', '#tags column:3', ...rows, ''].join('\n');
}
