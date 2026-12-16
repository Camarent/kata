/**
 * Text file picker for the add-source screen: opens the browser file chooser for one text file
 * and resolves with its name and text. The input is detached from the page; it only carries the
 * chooser, so nothing is left in the DOM after the pick.
 */

/** Longest source text, in characters, that the add-source screen accepts from a file. */
export const MAX_SOURCE_CHARS = 200000;

const SOURCE_FILE_ACCEPT = ".txt,.md,.markdown,text/plain";

export type PickedTextFile = { name: string; text: string };

function createFileInput(): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = SOURCE_FILE_ACCEPT;
  return input;
}

/**
 * Opens the file chooser. Resolves with the first chosen file, or null when the chooser is
 * cancelled or no file is chosen. Rejects when the file text is longer than MAX_SOURCE_CHARS.
 */
export function pickTextFile(
  createInput: () => HTMLInputElement = createFileInput,
): Promise<PickedTextFile | null> {
  return new Promise((resolve, reject) => {
    const input = createInput();
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }
        file.text().then((text) => {
          if (text.length > MAX_SOURCE_CHARS) {
            reject(
              new Error(
                `Source "${file.name}" is too large: it has ${text.length} characters, the limit is ${MAX_SOURCE_CHARS}.`,
              ),
            );
            return;
          }
          resolve({ name: file.name, text });
        }, reject);
      },
      { once: true },
    );
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}
