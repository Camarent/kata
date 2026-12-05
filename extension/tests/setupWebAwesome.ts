// jsdom lacks the modal <dialog> API and the ElementInternals validity surface. Web Awesome reads and calls
// them when it connects a wa-dialog or wa-button, so each access would reject unhandled and fail the run.
// Stub only what is missing; node-environment test files have no DOM, so they skip this.
if (typeof HTMLDialogElement === "function") {
  if (typeof HTMLDialogElement.prototype.showModal !== "function") {
    HTMLDialogElement.prototype.showModal = function (): void {
      this.setAttribute("open", "");
    };
  }
  if (typeof HTMLDialogElement.prototype.close !== "function") {
    HTMLDialogElement.prototype.close = function (): void {
      this.removeAttribute("open");
    };
  }
}
if (typeof ElementInternals === "function") {
  if (typeof ElementInternals.prototype.setValidity !== "function") {
    ElementInternals.prototype.setValidity = function (): void {};
  }
  if (typeof ElementInternals.prototype.setFormValue !== "function") {
    ElementInternals.prototype.setFormValue = function (): void {};
  }
  if (!("validity" in ElementInternals.prototype)) {
    Object.defineProperty(ElementInternals.prototype, "validity", { get: () => ({ valid: true }) });
  }
  // wa-input and wa-switch call setFormValue when their value changes; jsdom has no form-value surface.
  if (typeof ElementInternals.prototype.setFormValue !== "function") {
    ElementInternals.prototype.setFormValue = function (): void {};
  }
}
