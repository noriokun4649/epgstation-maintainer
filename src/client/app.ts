import { request, type Job, type Status } from './api/api.js';
import { setupSettings } from './settings/settings.js';
import { element, find, openDialog } from './ui/dom.js';
import { fromInputDate, toInputDate } from './ui/format.js';
import { tag } from './views/cells.js';
import { DescrambleView } from './views/descrambleView.js';
import { IncompleteView } from './views/incompleteView.js';
import { OrganizeView } from './views/organizeView.js';
import { RegisterView, type RegisterItem } from './views/registerView.js';
import { RelocateView } from './views/relocateView.js';
import type { Item } from './views/types.js';
import { UnregisterView } from './views/unregisterView.js';
import { PAGE_SIZE, type View } from './views/view.js';

const POLL_INTERVAL = 500;
const IDLE_POLL_INTERVAL = 10_000;
const SETTINGS_PAGE = 'settings';
const APPLICATION_NAME = 'EPGStation Maintainer';

const ui = {
  links: [...document.querySelectorAll<HTMLAnchorElement>('.navigation a')],
  appBar: find('app-bar', HTMLElement),
  version: find('version', HTMLElement),
  title: find('title', HTMLElement),
  recording: find('recording', HTMLElement),
  selectionBar: find('selection-bar', HTMLElement),
  selectionCount: find('selection-count', HTMLElement),
  clear: find('clear', HTMLButtonElement),
  analyze: find('analyze', HTMLButtonElement),
  run: find('run', HTMLButtonElement),
  job: find('job', HTMLElement),
  jobProgress: find('job-progress', HTMLProgressElement),
  jobMessage: find('job-message', HTMLElement),
  jobCancel: find('job-cancel', HTMLButtonElement),
  listPage: find('list-page', HTMLElement),
  settingsPage: find('settings-page', HTMLElement),
  problem: find('problem', HTMLElement),
  problemText: find('problem-text', HTMLElement),
  settingsProblem: find('settings-problem', HTMLElement),
  settingsProblemText: find('settings-problem-text', HTMLElement),
  description: find('description', HTMLElement),
  recommendation: find('recommendation', HTMLElement),
  filter: find('filter', HTMLInputElement),
  summary: find('summary', HTMLElement),
  selectRecommended: find('select-recommended', HTMLButtonElement),
  selectAll: find('select-all', HTMLButtonElement),
  selectNone: find('select-none', HTMLButtonElement),
  table: find('table', HTMLElement),
  head: find('head', HTMLElement),
  body: find('body', HTMLElement),
  empty: find('empty', HTMLElement),
  more: find('more', HTMLButtonElement),
  scan: find('scan', HTMLButtonElement),
  snackbar: find('snackbar', HTMLElement),
  snackbarText: find('snackbar-text', HTMLElement),
  snackbarClose: find('snackbar-close', HTMLButtonElement),
  confirm: find('confirm', HTMLDialogElement),
  confirmTitle: find('confirm-title', HTMLElement),
  confirmText: find('confirm-text', HTMLElement),
  confirmOk: find('confirm-ok', HTMLButtonElement),
  thumbnailRow: find('thumbnail-row', HTMLElement),
  thumbnail: find('thumbnail', HTMLInputElement),
  editor: find('editor', HTMLDialogElement),
  editTitle: find('edit-title', HTMLInputElement),
  editChannel: find('edit-channel', HTMLSelectElement),
  editStart: find('edit-start', HTMLInputElement),
  editEnd: find('edit-end', HTMLInputElement),
};

const relocateView = new RelocateView();
const registerView = new RegisterView();
const views: View[] = [
  relocateView, new OrganizeView(), new DescrambleView(), registerView, new UnregisterView(), new IncompleteView(),
];

let view: View = relocateView;
let isSettings = false;
let status: Status = { version: '', job: null, problem: null, recordingCount: 0 };
let watchedJob: Job | null = null;
let pollTimer: number | undefined;

function notify(text: string): void {
  ui.snackbarText.textContent = text;
  ui.snackbar.hidden = false;
}

function notifyError(error: unknown): void {
  if (error instanceof Error) {
    notify(error.message);
  } else {
    notify(String(error));
  }
}

function tableRow(item: Item): HTMLTableRowElement {
  const checkbox = element('input', {
    type: 'checkbox',
    id: `item-${item.key}`,
    checked: view.selected.has(item.key),
    disabled: !view.isSelectable(item),
    ariaLabel: `${item.title}を選択`,
  });
  const row = element('tr', {}, element('td', { className: 'selection' }, checkbox));
  for (const { label, isNumeric = false, cell } of view.columns) {
    const node = element('td', {}, cell(item));
    node.dataset['label'] = label;
    node.classList.toggle('is-numeric', isNumeric);
    row.append(node);
  }
  row.classList.toggle('is-selected', checkbox.checked);
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) {
      view.selected.add(item.key);
    } else {
      view.selected.delete(item.key);
    }
    row.classList.toggle('is-selected', checkbox.checked);
    renderControls();
  });
  return row;
}

function tableHead(): HTMLTableRowElement {
  const row = element('tr', {}, element('th', { ariaLabel: '選択' }));
  for (const { label, isNumeric = false } of view.columns) {
    const node = element('th', { scope: 'col', textContent: label });
    node.classList.toggle('is-numeric', isNumeric);
    row.append(node);
  }
  return row;
}

function renderList(): void {
  const items = view.filteredItems;
  ui.head.replaceChildren(tableHead());
  ui.body.replaceChildren(...items.slice(0, view.limit).map(tableRow));
  ui.table.hidden = items.length === 0;
  ui.more.hidden = items.length <= view.limit;
  ui.empty.hidden = items.length > 0;
  ui.empty.textContent = '該当する録画はありません';
  if (view.summary === null) {
    ui.empty.textContent = '「録画を検索」を押すと対象の録画を表示します';
  }
}

function render(): void {
  const page = document.location.hash.slice(1);
  isSettings = page === SETTINGS_PAGE;
  view = views.find((candidate) => candidate.name === page) ?? view;
  let current = view.name;
  ui.title.textContent = view.title;
  if (isSettings) {
    current = SETTINGS_PAGE;
    ui.title.textContent = '設定';
  }
  document.title = `${ui.title.textContent} - ${APPLICATION_NAME}`;
  for (const link of ui.links) {
    link.removeAttribute('aria-current');
    if (link.hash === `#${current}`) {
      link.setAttribute('aria-current', 'page');
    }
  }
  ui.listPage.hidden = isSettings;
  ui.settingsPage.hidden = !isSettings;
  ui.description.textContent = view.description;
  ui.recommendation.hidden = view.recommendation === '';
  ui.recommendation.replaceChildren(tag('推奨', 'good'), view.recommendation);
  ui.filter.value = view.filter;
  ui.run.textContent = view.runLabel;
  renderList();
  renderControls();
}

function renderControls(): void {
  const { job, problem, recordingCount } = status;
  const isBusy = job?.state === 'running';
  const count = view.selected.size;

  ui.version.textContent = '';
  if (status.version !== '') {
    ui.version.textContent = `v${status.version}`;
  }
  ui.problem.hidden = problem === null;
  ui.problemText.textContent = problem;
  ui.settingsProblem.hidden = problem === null;
  ui.settingsProblemText.textContent = problem;
  ui.recording.hidden = problem !== null;
  ui.recording.classList.toggle('is-active', recordingCount > 0);
  ui.recording.textContent = '録画なし';
  if (recordingCount > 0) {
    ui.recording.textContent = `${recordingCount}件を録画中`;
  }

  const isSelecting = count > 0 && !isSettings;
  ui.appBar.hidden = isSelecting;
  ui.selectionBar.hidden = !isSelecting;
  ui.selectionCount.textContent = `${count}件を選択`;
  ui.analyze.hidden = !view.needsAnalysis;
  ui.analyze.disabled = isBusy;
  ui.run.disabled = isBusy || !view.isRunnable;
  ui.scan.disabled = isBusy || problem !== null;
  ui.scan.hidden = isBusy || problem !== null;
  ui.selectAll.hidden = view.items.length === 0;
  ui.selectNone.hidden = view.items.length === 0;
  ui.selectNone.disabled = count === 0;
  ui.selectRecommended.hidden = view.recommendation === '' || view.items.length === 0;
  ui.summary.textContent = Object.entries(view.summary ?? {}).map(([name, value]) => `${name} ${value}件`).join(' / ');

  ui.job.hidden = !isBusy;
  if (job === null || !isBusy) {
    return;
  }
  ui.jobMessage.textContent = job.message;
  if (job.total === 0) {
    ui.jobProgress.removeAttribute('value');
  } else {
    ui.jobProgress.max = job.total;
    ui.jobProgress.value = job.done;
    ui.jobMessage.textContent = `${Math.floor(job.done)} / ${job.total}　${job.message}`;
  }
}

async function openEditor(item: RegisterItem): Promise<void> {
  ui.editTitle.value = item.title;
  ui.editChannel.replaceChildren(
    element('option', { value: '', textContent: '未選択' }),
    ...registerView.channels.map(({ id, name }) => element('option', { value: String(id), textContent: name })),
  );
  ui.editChannel.value = String(item.channelId ?? '');
  ui.editStart.value = toInputDate(item.startAt);
  ui.editEnd.value = toInputDate(item.endAt);
  if (!await openDialog(ui.editor)) {
    return;
  }
  const channel = registerView.channels.find(({ id }) => String(id) === ui.editChannel.value);
  registerView.edit(item, {
    title: ui.editTitle.value,
    channelId: channel?.id ?? null,
    startAt: fromInputDate(ui.editStart.value),
    endAt: fromInputDate(ui.editEnd.value),
  });
  render();
}

/** 完了した処理の結果の反映 */
async function reflect(finished: Job): Promise<void> {
  const target = views.find((candidate) => candidate.name === finished.feature);
  if (target !== undefined) {
    if (finished.action !== 'run') {
      target.resetEdits();
    }
    if (finished.action === 'scan') {
      target.selected.clear();
      target.limit = PAGE_SIZE;
    }
  }
  // 処理の影響が及ぶ他機能の一覧を含む再読み込み
  await Promise.all(views.map((candidate) => candidate.load()));
  render();
  notify(status.job?.message ?? '');
}

async function refresh(): Promise<void> {
  clearTimeout(pollTimer);
  let interval = IDLE_POLL_INTERVAL;
  try {
    status = await request<Status>('status');
    if (status.job?.state === 'running') {
      interval = POLL_INTERVAL;
      watchedJob = status.job;
    } else if (watchedJob !== null) {
      const finished = watchedJob;
      watchedJob = null;
      await reflect(finished);
    }
    renderControls();
  } catch (error) {
    notifyError(error);
  }
  pollTimer = setTimeout(refresh, interval);
}

async function start(action: string, body: object): Promise<void> {
  ui.snackbar.hidden = true;
  const { job } = await request<{ job: Job }>(`${view.name}/${action}`, body);
  watchedJob = job;
  await refresh();
}

async function run(): Promise<void> {
  const items = view.selectedItems.map((item) => view.toRequest(item));
  ui.confirmTitle.textContent = `${view.title}を実行しますか？`;
  ui.confirmText.textContent = `${await view.confirmText(items.length)}\n\n実行前にデータベースをバックアップします。`;
  ui.confirmOk.textContent = view.runLabel;
  ui.thumbnailRow.hidden = !view.canCreateThumbnail;
  if (await openDialog(ui.confirm)) {
    await start('run', { items, thumbnail: view.canCreateThumbnail && ui.thumbnail.checked });
  }
}

function select(items: Item[]): void {
  view.select(items);
  render();
}

/** 設定の適用後の全一覧の再読み込み */
async function reload(): Promise<void> {
  await refresh();
  if (status.problem === null) {
    for (const target of views) {
      target.resetEdits();
      await target.load();
    }
  }
  render();
}

function onClick(button: HTMLButtonElement, action: () => Promise<unknown>): void {
  button.addEventListener('click', () => {
    action().catch(notifyError);
  });
}

function bindEvents(): void {
  registerView.onEdit = openEditor;
  for (const target of views) {
    target.onChange = renderList;
  }
  window.addEventListener('hashchange', render);
  onClick(ui.scan, () => start('scan', {}));
  onClick(ui.analyze, () => start('analyze', { items: view.selectedItems.map(({ key }) => ({ key })) }));
  onClick(ui.run, run);
  onClick(ui.jobCancel, () => request('job/cancel', {}));
  ui.filter.addEventListener('input', () => {
    view.filter = ui.filter.value;
    view.limit = PAGE_SIZE;
    renderList();
  });
  ui.selectRecommended.addEventListener('click', () => select(view.filteredItems.filter((item) => item.isRecommended)));
  ui.selectAll.addEventListener('click', () => select(view.filteredItems.filter((item) => view.isBulkSelectable(item))));
  for (const button of [ui.clear, ui.selectNone]) {
    button.addEventListener('click', () => select([]));
  }
  ui.more.addEventListener('click', () => {
    view.limit += PAGE_SIZE;
    renderList();
  });
  ui.snackbarClose.addEventListener('click', () => {
    ui.snackbar.hidden = true;
  });
}

async function initialize(): Promise<void> {
  bindEvents();
  render();
  await setupSettings(async () => {
    await reload();
    notify('設定を保存しました');
  }, notifyError);
  await reload();
  if (status.problem !== null) {
    document.location.hash = SETTINGS_PAGE;
  }
}

initialize().catch(notifyError);
