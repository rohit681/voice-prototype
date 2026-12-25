// Where the assistant hands control back to the app. The prototype only shows the action;
// in the real app this is the router (e.g. "open:games" opens the games screen).

export class PrototypeActions {
  #view;
  constructor(view) { this.#view = view; }

  perform(action) {
    this.#view.setDetail('action', action);
    this.#view.addMessage('note', `App would now do: ${action}`);
  }
}
