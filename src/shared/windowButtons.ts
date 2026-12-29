/**
 * What a title bar has to know about its window's buttons.
 *
 * `all`: Loft draws minimize, maximize and close. `system`: the system draws its own over the
 * left end of the title bar, and takes them away while the window fills the screen.
 *
 * Nothing is sent where the title bar has just the one button it starts with.
 */
export type WindowButtonsState =
  | { kind: 'all'; maximized: boolean }
  | { kind: 'system'; fullScreen: boolean };
