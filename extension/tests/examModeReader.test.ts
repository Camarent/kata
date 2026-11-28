import { describe, expect, it } from "vitest";
import { readExamQuestion } from "../src/examModeReader";

function docOf(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

describe("readExamQuestion", () => {
  it("reads a question, its radio labels and the picked choice", () => {
    const doc = docOf(`
      <h2>What does TS stand for?</h2>
      <label><input type="radio" name="q1" checked> TypeScript</label>
      <label><input type="radio" name="q1"> Typed Script</label>`);
    expect(readExamQuestion(doc)).toEqual({
      kind: "read",
      question: "What does TS stand for?",
      choices: ["TypeScript", "Typed Script"],
      picked: "TypeScript",
    });
  });

  it("reads an aria radiogroup with aria-checked options", () => {
    const doc = docOf(`
      <div id="q" role="heading">Pick a color</div>
      <div role="radiogroup">
        <div role="radio" aria-checked="false" aria-label="Red"></div>
        <div role="radio" aria-checked="true" aria-label="Blue"></div>
      </div>`);
    expect(readExamQuestion(doc)).toEqual({
      kind: "read",
      question: "Pick a color",
      choices: ["Red", "Blue"],
      picked: "Blue",
    });
  });

  it("returns picked null when nothing is checked", () => {
    const doc = docOf(`
      <legend>Choose one</legend>
      <label><input type="checkbox"> Alpha</label>
      <label><input type="checkbox"> Beta</label>`);
    expect(readExamQuestion(doc)).toEqual({
      kind: "read",
      question: "Choose one",
      choices: ["Alpha", "Beta"],
      picked: null,
    });
  });

  it("is unreadable for a page of plain text", () => {
    const doc = docOf("<h1>Notes</h1><p>Just some reading text with no choices at all.</p>");
    expect(readExamQuestion(doc)).toEqual({ kind: "unreadable" });
  });

  it("is unreadable when the question is only an image", () => {
    const doc = docOf(`
      <img src="question.png" alt="">
      <label><input type="radio" name="q"> One</label>
      <label><input type="radio" name="q"> Two</label>`);
    expect(readExamQuestion(doc)).toEqual({ kind: "unreadable" });
  });

  it("is unreadable for a single choice", () => {
    const doc = docOf(`
      <h2>Only one?</h2>
      <label><input type="radio" name="q"> Lonely</label>`);
    expect(readExamQuestion(doc)).toEqual({ kind: "unreadable" });
  });

  it("leaves the document unchanged", () => {
    const doc = docOf(`
      <h2>Question</h2>
      <label><input type="radio" name="q" checked> A</label>
      <label><input type="radio" name="q"> B</label>`);
    const before = doc.documentElement.outerHTML;
    readExamQuestion(doc);
    expect(doc.documentElement.outerHTML).toBe(before);
  });
});
