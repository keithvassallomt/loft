/** One thing the user can share, as the picker draws it. Pictures are data URLs. */
export interface PickerSource {
  id: string;
  kind: 'screen' | 'window';
  name: string;
  picture: string;
  /** The icon of the program a window belongs to. */
  icon?: string;
}

export interface PickerState {
  sources: PickerSource[];
  /** The page asked for sound as well, so offer it. */
  sound: boolean;
}
