import { describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_CHARS, pickTextFile } from "../src/sourcePickers";

/**
 * Builds a real file input whose chooser is faked: clicking it fires `outcome`. The file list is
 * set on the element, since jsdom cannot pick a file.
 */
function fakeInput(outcome: { files: File[] } | "cancel"): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "file";
  Object.defineProperty(input, "files", {
    value: outcome === "cancel" ? null : outcome.files,
  });
  input.click = () => {
    input.dispatchEvent(new Event(outcome === "cancel" ? "cancel" : "change"));
  };
  return input;
}

describe("pickTextFile", () => {
  it("resolves with the name and text of the chosen file", async () => {
    const file = new File(["first line\nsecond line"], "notes.md", { type: "text/markdown" });

    const picked = await pickTextFile(() => fakeInput({ files: [file] }));

    expect(picked).toEqual({ name: "notes.md", text: "first line\nsecond line" });
  });

  it("resolves null when the chooser is cancelled", async () => {
    const picked = await pickTextFile(() => fakeInput("cancel"));

    expect(picked).toBeNull();
  });

  it("resolves null when no file is chosen", async () => {
    const picked = await pickTextFile(() => fakeInput({ files: [] }));

    expect(picked).toBeNull();
  });

  it("rejects with a too-large error when the text is over the limit", async () => {
    const file = new File(["x".repeat(MAX_SOURCE_CHARS + 1)], "big.txt");

    await expect(pickTextFile(() => fakeInput({ files: [file] }))).rejects.toThrow(
      /too large/,
    );
  });

  it("accepts a text file exactly at the limit", async () => {
    const file = new File(["x".repeat(MAX_SOURCE_CHARS)], "edge.txt");

    const picked = await pickTextFile(() => fakeInput({ files: [file] }));

    expect(picked?.text.length).toBe(MAX_SOURCE_CHARS);
  });

  it("returns a file named with markup characters as plain text, unchanged", async () => {
    const file = new File(["<script>alert(1)</script>"], "<b>x</b>.txt");

    const picked = await pickTextFile(() => fakeInput({ files: [file] }));

    expect(picked).toEqual({ name: "<b>x</b>.txt", text: "<script>alert(1)</script>" });
  });

  it("offers the four text types in accept", async () => {
    let accepted = "";
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
      this: HTMLInputElement,
    ) {
      accepted = this.accept;
      this.dispatchEvent(new Event("cancel"));
    });
    try {
      const picked = await pickTextFile();

      expect(picked).toBeNull();
    } finally {
      click.mockRestore();
    }
    expect(accepted.split(",")).toEqual([".txt", ".md", ".markdown", "text/plain"]);
  });

  it("never attaches the input to the page", async () => {
    let attached: boolean | undefined;
    await pickTextFile(() => {
      const input = fakeInput({ files: [] });
      input.click = () => {
        attached = input.isConnected;
        input.dispatchEvent(new Event("change"));
      };
      return input;
    });

    expect(attached).toBe(false);
    expect(document.querySelector("input[type=file]")).toBeNull();
  });
});
