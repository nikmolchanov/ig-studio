// The voice profile (~/.claude/instagram/voice.md): which of its answers are filled in.

/** One answer the profile asks for: a "- **Label:** value" line, a top-level numbered item, or a section's plain list. */
export interface VoiceField {
  section: string;
  label: string;
  /** 1-based line of the field in the file. */
  line: number;
  filled: boolean;
}

const HEADING = /^##\s+(.+?)\s*$/;
const FIELD = /^\s*-\s+\*\*(.+?):\*\*\s*(.*)$/;
const ITEM = /^(\s*)(\d+)\.\s*(.*)$/;
const BULLET = /^-(?:\s+(.*))?$/;

type Line =
  | { kind: "heading"; title: string }
  | { kind: "field"; label: string; value: string }
  | { kind: "item"; number: string; value: string; indented: boolean }
  | { kind: "bullet"; value: string }
  | { kind: "text" };

function parseLine(raw: string): Line {
  const heading = HEADING.exec(raw);
  if (heading) return { kind: "heading", title: heading[1]! };
  const field = FIELD.exec(raw);
  if (field) return { kind: "field", label: field[1]!, value: field[2]! };
  const item = ITEM.exec(raw);
  if (item) return { kind: "item", number: item[2]!, value: item[3]!, indented: item[1] !== "" };
  const bullet = BULLET.exec(raw);
  return bullet ? { kind: "bullet", value: bullet[1] ?? "" } : { kind: "text" };
}

/** Empty, or only a template hint in parentheses such as "(yes / mild / no)" or the app's "(заполните)". */
const answered = (value: string): boolean => value.trim() !== "" && !value.trim().startsWith("(");

/** Collects the answers line by line; `owner` is the answer that indented items and plain bullets add to. */
class Reader {
  readonly fields: VoiceField[] = [];
  private section = "";
  private owner: VoiceField | null = null;

  read(line: Line, at: number): void {
    if (line.kind === "heading") [this.section, this.owner] = [line.title, null];
    else if (!this.section || line.kind === "text") return;
    else if (line.kind === "field") this.add(line.label, at, answered(line.value));
    else if (line.kind === "item") this.item(line, at);
    else this.bullet(line.value, at);
  }

  private add(label: string, at: number, filled: boolean): VoiceField {
    const field = { section: this.section, label, line: at, filled };
    this.fields.push(field);
    return (this.owner = field);
  }

  /** Indented under a field, the item is part of that field's answer; at the margin it is an answer of its own. */
  private item(line: Extract<Line, { kind: "item" }>, at: number): void {
    if (line.indented && this.owner) {
      this.owner.filled ||= answered(line.value);
      return;
    }
    this.add(`${this.section} ${line.number}`, at, answered(line.value));
    this.owner = null;
  }

  /** A run of plain bullets is one answer named after its section, e.g. "Proof I can use". */
  private bullet(value: string, at: number): void {
    const owner = this.owner?.label === this.section ? this.owner : this.add(this.section, at, false);
    owner.filled ||= answered(value);
  }
}

/** Every answer under a "## " section of the profile, in file order. */
export function voiceFields(text: string): VoiceField[] {
  const reader = new Reader();
  text.split("\n").forEach((raw, i) => reader.read(parseLine(raw), i + 1));
  return reader.fields;
}
