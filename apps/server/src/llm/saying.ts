/**
 * Reads one text field out of a JSON object while the object is still being written, so a call can start speaking after
 * the first sentence instead of after the last bracket.
 */
const STOP = /[.!?।]["”’)]*(?=\s)/g;
/** "Dr. Rao" and "St. Mary's" aren't two sentences. */
const SHORT = /(?:^|\s)(?:dr|mr|mrs|ms|st|no|vs|prof|sr|jr|e\.g|i\.e|a\.m|p\.m)\.$/i;
const MIN_PART = 8;

export class Saying {
  private raw = '';
  private at = -1; // where the field's text begins
  private read = 0;
  private text = '';
  private said = 0;
  private open = true;
  constructor(private field: string) {}

  /** Adds what was just written. Returns the sentences that became complete. */
  push(more: string): string[] {
    this.raw += more;
    if (this.at < 0) {
      const m = new RegExp(`"${this.field}"\\s*:\\s*"`).exec(this.raw);
      if (!m) return [];
      this.at = this.read = m.index + m[0].length;
    }
    while (this.open && this.read < this.raw.length) {
      const c = this.raw[this.read]!;
      if (c === '"') { this.open = false; break; }
      if (c !== '\\') { this.text += c; this.read++; continue; }
      const code = this.raw.slice(this.read, this.read + (this.raw[this.read + 1] === 'u' ? 6 : 2));
      if (code.length < (code[1] === 'u' ? 6 : 2)) break; // the rest is still coming
      try { this.text += JSON.parse(`"${code}"`) as string; } catch { /* not a real escape: left out */ }
      this.read += code.length;
    }
    return this.parts();
  }
  private parts(): string[] {
    const out: string[] = [];
    STOP.lastIndex = this.said;
    for (let m = STOP.exec(this.text); m; m = STOP.exec(this.text)) {
      const end = m.index + m[0].length, part = this.text.slice(this.said, end);
      // Never in the middle of quoted words: those are kept together, exactly as they are.
      if (part.trim().length < MIN_PART || SHORT.test(part) || (part.match(/["“”]/g)?.length ?? 0) % 2) continue;
      out.push(part.trim());
      this.said = end;
    }
    if (!this.open && this.text.slice(this.said).trim()) { out.push(this.text.slice(this.said).trim()); this.said = this.text.length; }
    return out;
  }
  get started() { return this.at >= 0; }
  /** The whole field has been written. */
  get complete() { return this.at >= 0 && !this.open; }
  /** What was written before the field. */
  before(): Record<string, unknown> {
    const head = this.raw.slice(this.raw.indexOf('{'), this.raw.lastIndexOf(`"${this.field}"`, this.at)).replace(/,\s*$/, '');
    try { return JSON.parse(`${head}}`) as Record<string, unknown>; } catch { return {}; }
  }
  /** The field's text so far. */
  get whole() { return this.text; }
  get all() { return this.raw; }
}
