import type { PickerState } from '../../shared/pickerTypes';

declare global {
  interface Window {
    loftPicker: {
      onState(cb: (state: PickerState) => void): void;
      share(id: string, sound: boolean): void;
      cancel(): void;
    };
  }
}
