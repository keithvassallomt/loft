import type { PickerSource } from '../../shared/pickerTypes';

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const lists = { screen: byId('screen'), window: byId('window') };
const share = byId<HTMLButtonElement>('share');
const sound = byId<HTMLInputElement>('sound');

/** What is drawn, by id. Kept between updates, so the choice, the keyboard focus and the scroll
 *  position stay where the user left them. */
const drawn = new Map<string, { row: HTMLLabelElement; update(s: PickerSource): void }>();
let soundWanted = false;

const chosen = (): HTMLInputElement | null => document.querySelector('input[name=source]:checked');

function refresh(): void {
  const choice = chosen();
  share.disabled = choice === null;
  // The sound would be the whole computer's, so it doesn't belong with one window.
  byId('sound-row').hidden = !soundWanted || choice?.dataset.kind === 'window';
}

function submit(): void {
  const choice = chosen();
  if (choice) window.loftPicker.share(choice.value, sound.checked && choice.dataset.kind === 'screen');
}

function draw(source: PickerSource): { row: HTMLLabelElement; update(s: PickerSource): void } {
  const row = document.createElement('label');
  row.className = 'source';
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'source';
  input.value = source.id;
  input.dataset.kind = source.kind;
  const picture = document.createElement('img');
  picture.className = 'picture';
  picture.alt = '';
  const name = document.createElement('div');
  name.className = 'name';
  const icon = document.createElement('img');
  icon.alt = '';
  const text = document.createElement('span');
  name.append(icon, text);
  row.append(input, picture, name);
  row.addEventListener('dblclick', submit);
  return {
    row,
    update(s) {
      // Another program's window title: text only, never markup.
      text.textContent = s.name;
      row.title = s.name;
      if (s.picture) picture.src = s.picture;
      else picture.removeAttribute('src');
      icon.hidden = !s.icon;
      if (s.icon) icon.src = s.icon;
    },
  };
}

window.loftPicker.onState((state) => {
  soundWanted = state.sound;
  const ids = new Set(state.sources.map((s) => s.id));
  for (const [id, { row }] of drawn) {
    if (!ids.has(id)) { row.remove(); drawn.delete(id); }
  }
  for (const source of state.sources) {
    let item = drawn.get(source.id);
    if (!item) {
      item = draw(source);
      drawn.set(source.id, item);
      lists[source.kind].append(item.row); // at the end, so nothing moves under the pointer
    }
    item.update(source);
  }
  byId('none').hidden = lists.window.childElementCount > 0;
  refresh();
});

document.addEventListener('change', refresh);
byId('form').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
byId('cancel').addEventListener('click', () => window.loftPicker.cancel());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.loftPicker.cancel(); });
