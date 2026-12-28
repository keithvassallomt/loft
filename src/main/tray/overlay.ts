/** Which overlay the tray icon should carry. */
export type OverlayKind = 'none' | 'unread' | 'dnd';

/**
 * Pick the overlay for the current aggregate state. DND takes visual precedence
 * over unread (match `tray.rs`: dash when DND, else red dot when unread). Pure.
 */
export function overlayFor(totalUnread: number, anyDnd: boolean): OverlayKind {
  if (anyDnd) return 'dnd';
  if (totalUnread > 0) return 'unread';
  return 'none';
}
