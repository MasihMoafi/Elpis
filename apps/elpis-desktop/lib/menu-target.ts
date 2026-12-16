/** Menus take focus before the desktop runs an editing command. Preserve the selection in its original field. */
export function rememberMenuTarget(target: HTMLElement) {
  const field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null;
  const start = field?.selectionStart;
  const end = field?.selectionEnd;
  const direction = field?.selectionDirection;
  const selection = window.getSelection();
  const range = !field && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  return () => {
    if (!target.isConnected) return false;
    target.focus({ preventScroll: true });
    if (field && start != null && end != null) {
      field.setSelectionRange(start, end, direction ?? "none");
    } else if (range?.startContainer.isConnected && selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return true;
  };
}
