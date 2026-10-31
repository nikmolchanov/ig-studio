import { describe, expect, it } from "vitest";
import { voiceFields } from "../src/domain/voice.ts";

const PROFILE = `# voice.md

Intro text with a - **Fake:** field above any section is ignored.

## Who I am

- **Name:** Nikita
- **Handle:**
- **Who I am talking to:** (be specific: "photographers charging under $2,000",
  not "creatives")
- **Do I swear:** (yes / mild / no)

## What I sound like

- **Three of my own captions:**
  1. "This goat has dinner on an active volcano."
  2. (paste)
- **Pace:** (заполните)
- **Words I never say:**
  1.
  2.

## My positions

1. Drones belong in travel films.
2. (заполните)
3.

## Proof I can use

-
-

## Off limits

- **Never mislead** about what is on screen.
- Fake places.
- **Topics I do not post about:**
`;

describe("voiceFields", () => {
  const fields = voiceFields(PROFILE);

  it("finds every field under a section with its line", () => {
    expect(fields.map((f) => [f.section, f.label, f.line])).toEqual([
      ["Who I am", "Name", 7],
      ["Who I am", "Handle", 8],
      ["Who I am", "Who I am talking to", 9],
      ["Who I am", "Do I swear", 11],
      ["What I sound like", "Three of my own captions", 15],
      ["What I sound like", "Pace", 18],
      ["What I sound like", "Words I never say", 19],
      ["My positions", "My positions 1", 25],
      ["My positions", "My positions 2", 26],
      ["My positions", "My positions 3", 27],
      ["Proof I can use", "Proof I can use", 31],
      ["Off limits", "Off limits", 36],
      ["Off limits", "Topics I do not post about", 38],
    ]);
  });

  it("counts a field as filled only with a real answer, not a hint in parentheses", () => {
    expect(fields.filter((f) => f.filled).map((f) => f.label)).toEqual(["Name", "Three of my own captions", "My positions 1", "Off limits"]);
  });

  it("keeps a numbered item at the margin apart from the field above it", () => {
    expect(voiceFields("## Mix\n- **Name:**\n1. My own answer\n  2. indented, but no field owns it")).toEqual([
      { section: "Mix", label: "Name", line: 2, filled: false },
      { section: "Mix", label: "Mix 1", line: 3, filled: true },
      { section: "Mix", label: "Mix 2", line: 4, filled: true },
    ]);
  });

  it("reads an empty profile as having no fields", () => {
    expect(voiceFields("")).toEqual([]);
    expect(voiceFields("- **Name:** x")).toEqual([]);
  });
});
