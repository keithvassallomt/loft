import { userInfo } from 'node:os';

/**
 * The pipe for Connected Apps. Pipe names are shared by the whole computer, and two users can be
 * signed in at once, so the user's name is part of it. Windows lets no other user write to a pipe
 * made this way, though they can open it to listen.
 */
export function pipePath(user: string = userInfo().username): string {
  return `\\\\.\\pipe\\chat.loft.Loft-${user}`;
}
