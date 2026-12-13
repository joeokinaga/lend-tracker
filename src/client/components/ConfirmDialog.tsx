import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef } from "react";

/**
 * A confirmation inside the page, not the browser's confirm(): that one looks different (and can
 * be blocked) inside LIFF, and cannot be tested. It behaves as a modal dialog should:
 * - the cancel button has the focus when it opens (the safe answer first), Tab stays inside it,
 *   Escape closes it, and the focus goes back to where it was when it closes;
 * - it is announced as a dialog with a title and a description;
 * - while the action runs, nothing in it can be pressed again.
 * The page behind it should be made `inert` by the caller.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger = false,
  busy,
  error,
  returnFocusTo,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  /** A message to show if the action failed. The dialog stays open so the user can try again. */
  error: string | null;
  /**
   * The button that opened the dialog. Given by the caller because Safari on iPhone (and so the
   * browser inside LINE on iPhone) does not move the focus to a button when it is tapped, so
   * "the element that had the focus" would be the page itself.
   */
  returnFocusTo: HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    return () => {
      // Back to the button that opened the dialog, if it is still on the page.
      if (returnFocusTo?.isConnected) returnFocusTo.focus();
    };
    // The button that opened the dialog does not change while it is open, so this runs when the
    // dialog opens and when it closes.
  }, [returnFocusTo]);

  // While the action runs the buttons are disabled, which would drop the focus onto the page
  // behind (where Escape would no longer reach the dialog). Keep it on the dialog itself; after a
  // failure, put it back on the safe button.
  useEffect(() => {
    if (busy) dialogRef.current?.focus();
    else if (error) cancelRef.current?.focus();
  }, [busy, error]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      if (!busy) onCancel();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [
      ...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []),
    ];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) {
      event.preventDefault(); // everything is disabled while the action runs: keep the focus here
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="dialog-backdrop">
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId}>{title}</h2>
        <div id={descriptionId}>{children}</div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="form-actions">
          <button
            ref={cancelRef}
            type="button"
            className="button button-secondary"
            onClick={onCancel}
            disabled={busy}
          >
            やめる
          </button>
          <button
            type="button"
            className={`button${danger ? " button-danger" : ""}`}
            onClick={onConfirm}
            disabled={busy}
            aria-busy={busy}
          >
            {busy ? "処理しています…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
