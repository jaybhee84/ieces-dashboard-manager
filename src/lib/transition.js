import { flushSync } from "react-dom";

// Animates between screens; styles.css names the elements that carry over.
// direction: "forward" | "back" sets which way the page slides.
export const withTransition = (update, direction = "forward") => {
  if (!document.startViewTransition) return update();
  document.documentElement.dataset.nav = direction;
  // "ready" rejects when a newer transition replaces this one; the update still runs.
  document.startViewTransition(() => flushSync(update)).ready.catch(() => {});
};
