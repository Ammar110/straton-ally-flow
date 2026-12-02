type Navigate = (to: string) => void;

let navigate: Navigate | null = null;

/** Called once by the bridge inside the router. */
export function setAppNavigate(fn: Navigate | null) {
  navigate = fn;
}

/**
 * Move within Flow without a page load. Used by things that render outside a
 * router context (a link inside message text, say); falls back to a normal
 * navigation when there is no router (tests, or a link opened before the app
 * finished booting).
 */
export function openAppLink(to: string) {
  if (navigate) navigate(to);
  else window.location.assign(to);
}
