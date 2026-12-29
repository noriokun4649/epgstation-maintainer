import { request, type ConnectionCheck, type Settings } from '../api/api.js';
import { element, find, iconButton } from '../ui/dom.js';

const ui = {
  form: find('settings-form', HTMLFormElement),
  epgstationUrl: find('epgstation-url', HTMLInputElement),
  epgstationResult: find('epgstation-result', HTMLElement),
  mirakurunUrl: find('mirakurun-url', HTMLInputElement),
  mirakurunResult: find('mirakurun-result', HTMLElement),
  check: find('check', HTMLButtonElement),
  databasePath: find('database-path', HTMLInputElement),
  roots: find('roots', HTMLElement),
  addRoot: find('add-root', HTMLButtonElement),
};

let rootCount = 0;

function rootField(label: string, value: string): HTMLElement {
  rootCount += 1;
  const id = `root-${rootCount}`;
  return element(
    'div', { className: 'field' },
    element('input', { id, value, required: true }),
    element('label', { htmlFor: id, textContent: label }),
  );
}

function addRoot(name: string, path: string): void {
  const row = element('div', { className: 'root' }, rootField('保存先名', name), rootField('フォルダーのパス', path));
  row.append(iconButton('delete', 'この保存先を削除', () => row.remove()));
  ui.roots.append(row);
}

function readRoots(): Settings['recorded'] {
  return [...ui.roots.children].map((row) => {
    const [name, path] = [...row.querySelectorAll('input')].map((input) => input.value.trim());
    return { name: name ?? '', path: path ?? '' };
  });
}

function show(settings: Settings): void {
  ui.epgstationUrl.value = settings.epgstationUrl;
  ui.mirakurunUrl.value = settings.mirakurunUrl;
  ui.databasePath.value = settings.databasePath;
  ui.roots.replaceChildren();
  for (const { name, path } of settings.recorded) {
    addRoot(name, path);
  }
}

function read(): Settings {
  return {
    databasePath: ui.databasePath.value,
    recorded: readRoots(),
    epgstationUrl: ui.epgstationUrl.value,
    mirakurunUrl: ui.mirakurunUrl.value,
  };
}

/** 接続の確認と不足している保存先名の追加 */
async function check(): Promise<void> {
  const result = await request<ConnectionCheck>('settings/check', read());
  for (const [node, connection] of [
    [ui.epgstationResult, result.epgstation], [ui.mirakurunResult, result.mirakurun],
  ] as const) {
    node.textContent = connection.message;
    node.classList.toggle('is-error', !connection.isConnected);
  }
  const names = new Set(readRoots().map((root) => root.name));
  for (const name of result.recordedNames.filter((candidate) => !names.has(candidate))) {
    addRoot(name, '');
  }
}

/** 設定画面の準備 */
export async function setupSettings(onSaved: () => Promise<void>, onError: (error: unknown) => void): Promise<void> {
  ui.addRoot.addEventListener('click', () => addRoot('', ''));
  ui.check.addEventListener('click', () => {
    ui.check.disabled = true;
    check().catch(onError).finally(() => {
      ui.check.disabled = false;
    });
  });
  ui.form.addEventListener('submit', (event) => {
    event.preventDefault();
    request<Settings>('settings', read()).then((settings) => {
      show(settings);
      return onSaved();
    }).catch(onError);
  });
  show(await request<Settings>('settings'));
}
