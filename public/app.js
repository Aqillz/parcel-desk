const navigation = document.querySelector('#navigation');
const sessionActions = document.querySelector('#session-actions');
const content = document.querySelector('#content');
const notice = document.querySelector('#notice');
const dialog = document.querySelector('#dialog');
const dialogContent = document.querySelector('#dialog-content');
const dialogNotice = document.querySelector('#dialog-notice');
const statusLabels = { ready: 'Ready for pickup', requested: 'Pickup requested', collected: 'Collected' };
const dateOnly = new Intl.DateTimeFormat('en-MY', {
  timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric'
});
const currency = new Intl.NumberFormat('en-MY', { style: 'currency', currency: 'MYR' });
const demoParcels = [
  { tracking: 'PD-DEMO-1042', courier: 'Pos Laju', status: 'ready' },
  { tracking: 'PD-DEMO-1038', courier: 'J&T Express', status: 'requested' },
  { tracking: 'PD-DEMO-1027', courier: 'DHL Express', status: 'collected' }
];

let workspace = { profile: null };
let view = 'overview';
let busy = false;
let dialogBusy = false;

function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(child => child !== null && child !== undefined));
  return node;
}

function icon(text, className) {
  const node = element('span', className, text);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function button(label, action, className = 'secondary', id) {
  const node = element('button', `button ${className}`, label);
  node.type = 'button';
  if (action) node.dataset.action = action;
  if (id) node.dataset.id = id;
  return node;
}

function message(target, text = '', error = false) {
  target.textContent = text;
  target.hidden = !text;
  target.classList.toggle('error', error);
}

async function api(path, body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  };
  let response;
  try {
    response = await fetch(`/api/${path}`, options);
  } catch {
    throw new Error('The connection was interrupted. Please try again.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? 'The service is temporarily unavailable.');
  return result;
}

function formatDate(stamp) {
  return stamp ? dateOnly.format(stamp) : 'Sample';
}

function badge(status) {
  return element('span', `badge ${status}`, statusLabels[status]);
}

function isStaff() {
  return workspace.profile?.role === 'staff';
}

function renderShell() {
  const views = [['overview', 'Overview', '⌂']];
  if (workspace.profile) views.push(
    ['parcels', isStaff() ? 'Parcel register' : 'My parcels', '▣'],
    ['rewards', isStaff() ? 'Reward inventory' : 'Rewards', '✧'],
    ['receipts', 'Receipts', '▤']
  );
  navigation.replaceChildren(element('p', 'nav-caption', 'WORKSPACE'));
  for (const [id, name, glyph] of views) {
    const link = element('button', 'nav-button', icon(glyph, 'nav-icon'), name);
    link.type = 'button';
    link.dataset.action = 'navigate';
    link.dataset.id = id;
    if (view === id) link.setAttribute('aria-current', 'page');
    navigation.append(link);
  }
  const track = element('button', 'nav-button', icon('⌕', 'nav-icon'), 'Track parcel');
  track.type = 'button';
  track.dataset.action = 'track';
  navigation.append(track);
  document.querySelector('#breadcrumb').textContent = `Workspace / ${views.find(([id]) => id === view)?.[1] ?? 'Overview'}`;

  sessionActions.replaceChildren();
  const profile = workspace.profile;
  if (profile) {
    sessionActions.append(element('span', 'mode-label', `${profile.demo ? 'Demo ' : ''}${isStaff() ? 'staff' : 'customer'}`));
    if (profile.demo) sessionActions.append(button(isStaff() ? 'Customer view' : 'Staff view', 'switch', 'secondary small'));
    sessionActions.append(button(profile.demo ? 'Exit demo' : 'Sign out', 'sign-out', 'quiet'));
  } else if (workspace.accountsEnabled) {
    sessionActions.append(button('Sign in', 'sign-in', 'secondary small'), button('Create account', 'register', 'small'));
  } else {
    sessionActions.append(element('span', 'mode-label', 'Public demo'), button('Launch demo', 'demo', 'small'));
  }
}

function pageHeading(title, description, action) {
  return element('div', 'page-heading',
    element('div', '', element('h1', '', title), element('p', '', description)), action);
}

function stats(counts, balance) {
  const cards = [
    ['▣', 'Ready for pickup', counts.ready ?? 0],
    ['◷', 'Pickup requested', counts.requested ?? 0],
    ['✓', 'Collected', counts.collected ?? 0],
    ...(balance === null ? [['≡', 'Total parcels', Object.values(counts).reduce((sum, n) => sum + n, 0)]]
      : [['✧', 'Reward points', balance]])
  ];
  return element('div', 'stats', ...cards.map(([glyph, label, value]) =>
    element('div', 'stat', icon(glyph, 'stat-icon'),
      element('div', '', element('strong', '', String(value)), element('span', '', label)))));
}

function table(headers, rows, label) {
  const heading = element('tr', '', ...headers.map(name => {
    const column = element('th', '', name);
    column.scope = 'col';
    return column;
  }));
  const wrap = element('div', 'table-wrap', element('table', '',
    element('thead', '', heading),
    element('tbody', '', ...rows.map(row => element('tr', '', ...row.map(cell => element('td', '', cell)))))));
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', label);
  return wrap;
}

function parcelTable(parcels, preview, label) {
  if (parcels.length === 0) return element('p', 'empty', 'No parcels match this view.');
  const columns = ['Tracking number', 'Courier', ...(isStaff() ? ['Recipient'] : []), 'Arrived', 'Status'];
  if (!preview) columns.push('Actions');
  return table(columns, parcels.map(parcel => {
    const info = [parcel.tracking, parcel.courier, ...(isStaff() ? [parcel.recipient] : []),
      formatDate(parcel.arrived_at), badge(parcel.status)];
    if (!preview) info.push(element('div', 'row-actions', button('Details', 'details', 'quiet small', parcel.id)));
    return info;
  }), label);
}

function panel(title, description, body, action) {
  return element('section', 'panel', element('div', 'panel-head',
    element('div', '', element('h2', '', title), description ? element('p', '', description) : null),
    action), body);
}

function overview() {
  const profile = workspace.profile;
  const guest = !profile;
  const staff = isStaff();
  const heading = guest
    ? pageHeading('Parcel overview', 'Campus parcel pickup, tracking, and rewards in one workspace.')
    : pageHeading(staff ? 'Desk overview' : `Welcome, ${profile.name}`,
      staff ? 'Register deliveries, confirm handovers, and manage rewards.' : 'Request a pickup, find receipts, and use your reward points.',
      staff ? button('Register parcel', 'add-parcel', '') : button('Customer ID', 'customer-id', 'secondary'));
  const hero = guest
    ? element('section', 'hero',
      element('div', '', element('span', 'hero-label', 'Interactive portfolio demo'),
        element('h2', '', 'From arrival to pickup'),
        element('p', '', 'Try the customer and staff workflows with sample parcels, collection receipts, and a points shop.'),
        element('div', 'hero-actions', button('Launch demo', 'demo', 'mint'), button('Track a parcel', 'track', 'light-outline'))),
      element('div', 'hero-mark', element('strong', '', 'RM1'), element('span', '', 'desk fee per pickup')))
    : element('section', 'hero',
      element('div', '', element('span', 'hero-label', staff ? 'Desk operations' : 'Pickup desk'),
        element('h2', '', staff ? 'Manage parcel handovers' : 'Collect at the campus desk'),
        element('p', '', staff
          ? 'Confirm a collection after the parcel is handed over and the desk fee is paid.'
          : 'Request a pickup when your parcel is ready. Each completed collection earns 20 reward points.'),
        element('div', 'hero-actions', button(staff ? 'Register parcel' : 'My parcels',
          staff ? 'add-parcel' : 'navigate', 'mint', staff ? undefined : 'parcels'))),
      element('div', 'hero-mark', element('strong', '', String(staff
        ? (workspace.counts.ready ?? 0) + (workspace.counts.requested ?? 0) : profile.points)),
      element('span', '', staff ? 'awaiting handover' : 'reward points')));
  const counts = guest ? { ready: 1, requested: 1, collected: 1 } : workspace.counts;
  const latest = (guest ? demoParcels : workspace.parcels).slice(0, 5);
  return [
    heading, hero, stats(counts, guest ? 85 : staff ? null : profile.points),
    panel(guest ? 'Sample parcels' : 'Recent parcels',
      guest ? 'A preview of the customer workspace.' : 'Most recent deliveries in this workspace.',
      parcelTable(latest, guest, guest ? 'Sample parcels' : 'Recent parcels'),
      guest ? button('Try sample tracking', 'sample-track', 'secondary small')
        : button('View parcels', 'navigate', 'secondary small', 'parcels'))
  ];
}

function parcelsView() {
  const rows = element('div');
  const search = element('input', 'search');
  search.type = 'search';
  search.placeholder = 'Search parcels';
  search.setAttribute('aria-label', 'Search by number, courier, status, or recipient');
  const filter = () => {
    const query = search.value.trim().toLowerCase();
    const matches = workspace.parcels.filter(parcel => (
      [parcel.tracking, parcel.courier, statusLabels[parcel.status], parcel.recipient]
        .some(value => value?.toLowerCase().includes(query))
    ));
    rows.replaceChildren(parcelTable(matches, false, 'Parcel list'));
  };
  search.addEventListener('input', filter);
  filter();
  return [
    pageHeading(isStaff() ? 'Parcel register' : 'My parcels',
      isStaff() ? 'Assign new deliveries to a customer ID and confirm collection at the desk.'
        : 'Open a parcel to request pickup or view its tracking code.',
      isStaff() ? button('Register parcel', 'add-parcel', '') : button('Customer ID', 'customer-id')),
    panel('Parcel list', 'Showing up to 100 recent deliveries.', rows, search)
  ];
}

function rewardsView() {
  const heading = pageHeading(isStaff() ? 'Reward inventory' : 'Rewards',
    isStaff() ? 'Manage the items customers can redeem with points.'
      : `You have ${workspace.profile.points} points to spend.`,
    isStaff() ? button('Add reward', 'add-reward', '') : null);
  const grid = element('div', 'reward-grid');
  for (const reward of workspace.rewards) {
    const canRedeem = reward.stock > 0 && workspace.profile.points >= reward.cost;
    const action = isStaff() ? button('Edit reward', 'edit-reward', 'secondary', reward.id)
      : button(reward.stock === 0 ? 'Out of stock' : canRedeem ? 'Redeem' : 'More points needed',
        'redeem', '', reward.id);
    action.disabled = !isStaff() && !canRedeem;
    grid.append(element('article', 'reward-card',
      icon({ Drink: '♨', Stationery: '▤', Extra: '✧' }[reward.category], 'reward-icon'),
      element('h2', '', reward.name),
      element('p', '', `${reward.cost} points · ${reward.stock} in stock`), action));
  }
  const history = workspace.redemptions.length
    ? table(['Reward', 'Points used', 'Redeemed'], workspace.redemptions.map(record =>
      [record.reward_name, String(record.points), formatDate(record.redeemed_at)]), 'Redemption history')
    : element('p', 'empty', 'Your redemptions will appear here.');
  return [heading, workspace.rewards.length ? grid : element('p', 'panel empty', 'No rewards are available yet.'),
    isStaff() ? null : panel('Redemption history', '', history)];
}

function receiptsView() {
  const receipts = workspace.parcels.filter(parcel => parcel.status === 'collected');
  const rows = receipts.map(parcel => [parcel.tracking, formatDate(parcel.collected_at),
    currency.format(parcel.fee_cents / 100), button('View receipt', 'receipt', 'secondary small', parcel.id)]);
  return [
    pageHeading('Collection receipts', 'Desk fee records for completed parcel pickups.'),
    panel('Recent receipts', '', rows.length
      ? table(['Tracking number', 'Collected', 'Desk fee', 'Receipt'], rows, 'Collection receipts')
      : element('p', 'empty', 'Receipts appear after staff confirm a collection.'))
  ];
}

function render() {
  renderShell();
  const nodes = { overview, parcels: parcelsView, rewards: rewardsView, receipts: receiptsView }[view]();
  content.replaceChildren(...nodes.filter(Boolean));
  content.setAttribute('aria-busy', 'false');
}

async function refresh() {
  workspace = await api('workspace');
  if (!workspace.profile) view = 'overview';
  render();
}

function showDialog(title, ...nodes) {
  document.querySelector('#dialog-title').textContent = title;
  message(dialogNotice);
  dialogContent.replaceChildren(element('div', 'dialog-stack', ...nodes));
  if (!dialog.open) dialog.showModal();
}

function field(label, name, options = {}) {
  const input = element('input');
  Object.assign(input, { name, required: true, ...options });
  return [element('label', 'field', label, input), input];
}

function form(fields, label, onSubmit) {
  const submit = element('button', 'button', label);
  submit.type = 'submit';
  const node = element('form', 'dialog-stack', ...fields, submit);
  node.addEventListener('submit', async event => {
    event.preventDefault();
    if (dialogBusy) return;
    dialogBusy = true;
    submit.disabled = true;
    message(dialogNotice);
    try {
      await onSubmit(Object.fromEntries(new FormData(node)));
    } catch (error) {
      message(dialogNotice, error.message, true);
    } finally {
      dialogBusy = false;
      submit.disabled = false;
    }
  });
  return node;
}

function revealValue(label, value, type = 'text') {
  const [row, input] = field(label, 'copy-value', { readOnly: true, value, type });
  const copy = button(`Copy ${label.toLowerCase()}`, null);
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(value);
      message(dialogNotice, 'Copied to your clipboard.');
    } catch {
      input.focus();
      input.select();
      message(dialogNotice, 'Select and copy the value shown.');
    }
  });
  return [row, copy];
}

function details(rows) {
  return element('dl', 'details', ...rows.flatMap(([term, value]) =>
    [element('dt', '', term), element('dd', '', value)]));
}

function trackDialog(sample = false) {
  const [code] = field('Public tracking code', 'code', { maxLength: 36, value: sample ? 'PD-DEMO-1042' : '' });
  const result = element('div');
  result.setAttribute('aria-live', 'polite');
  const lookup = form([code], 'Check status', async body => {
    result.replaceChildren();
    const { parcel } = await api('track', body);
    result.replaceChildren(details([
      ['Tracking number', parcel.tracking], ['Courier', parcel.courier], ['Status', badge(parcel.status)]
    ]));
  });
  showDialog('Track a parcel', element('p', '', 'Use the public tracking code from ParcelDesk. The result shows the parcel status.'),
    lookup, result);
  if (sample) lookup.requestSubmit();
}

function accountDialog(register) {
  const [credential] = register
    ? field('Display name', 'name', { minLength: 2, maxLength: 70, autoComplete: 'name' })
    : field('Access key', 'key', { type: 'password', minLength: 64, maxLength: 64, autoComplete: 'current-password' });
  showDialog(register ? 'Create a customer account' : 'Sign in',
    element('p', '', register ? 'Save your generated access key. You will need it to return to your account.'
      : 'Enter the access key issued for your account.'),
    form([credential], register ? 'Create account' : 'Sign in', async body => {
      if (register) {
        const { key } = await api('register', body);
        showDialog('Save your access key', element('p', '', 'Keep this key somewhere private. ParcelDesk shows it once.'),
          ...revealValue('Access key', key), button('Done', 'close', ''));
        await refresh();
      } else {
        await api('sign-in', { key: body.key.trim() });
        await complete('Signed in.');
      }
    }));
}

function parcelDialog(id) {
  const parcel = workspace.parcels.find(item => item.id === id);
  if (!parcel) return;
  const information = details([
    ['Courier', parcel.courier], ['Arrived', formatDate(parcel.arrived_at)], ['Status', badge(parcel.status)],
    ['Collection fee', currency.format(parcel.fee_cents / 100)]
  ]);
  const tracking = revealValue('Public tracking code', parcel.id);
  if (parcel.status === 'collected') {
    showDialog(parcel.tracking, information, ...tracking, button('View receipt', 'receipt', 'secondary', id));
    return;
  }
  const action = isStaff() ? button('Confirm collection', 'collect', '', id) : parcel.status === 'ready'
    ? button('Request pickup', 'request', '', id)
    : element('p', '', 'Your request is at the desk. Show your tracking number when you collect the parcel.');
  showDialog(parcel.tracking, information, ...tracking, action);
}

function receiptDialog(id) {
  const parcel = workspace.parcels.find(item => item.id === id && item.status === 'collected');
  if (!parcel) return;
  showDialog('Collection receipt', element('p', '', `ParcelDesk · ${workspace.profile.demo ? 'Demo receipt' : 'Desk collection'}`),
    details([['Tracking number', parcel.tracking], ['Courier', parcel.courier],
      ['Collected', formatDate(parcel.collected_at)], ['Desk fee', currency.format(parcel.fee_cents / 100)],
      ['Reward points', String(parcel.points_awarded)]]), button('Print receipt', 'print'));
}

function addParcelDialog() {
  const [recipient] = field('Customer ID', 'recipient', { placeholder: 'PD-…', maxLength: 15 });
  const [tracking] = field('Carrier tracking number', 'tracking', { minLength: 4, maxLength: 45 });
  const [courier] = field('Courier', 'courier', { minLength: 2, maxLength: 50 });
  showDialog('Register parcel', element('p', '', 'Ask the recipient for the customer ID from their ParcelDesk account.'),
    form([recipient, tracking, courier], 'Register parcel', async body => {
      await api('parcels', body);
      await complete('Parcel registered.');
    }));
}

function rewardDialog(id) {
  const reward = workspace.rewards.find(item => item.id === id);
  const [name] = field('Reward name', 'name', { minLength: 2, maxLength: 65, value: reward?.name ?? '' });
  const [cost] = field('Points cost', 'cost', { type: 'number', min: 1, max: 10000, value: reward?.cost ?? '' });
  const [stock] = field('Stock', 'stock', { type: 'number', min: 0, max: 10000, value: reward?.stock ?? '' });
  const select = element('select', '', ...['Drink', 'Stationery', 'Extra'].map(value => element('option', '', value)));
  select.name = 'category';
  select.value = reward?.category ?? 'Drink';
  const category = element('label', 'field', 'Category', select);
  showDialog(reward ? 'Edit reward' : 'Add reward',
    form([name, category, cost, stock], 'Save reward', async body => {
      const data = { ...body, cost: Number(body.cost), stock: Number(body.stock) };
      if (reward) data.revision = reward.revision;
      await api(reward ? `rewards/${id}/edit` : 'rewards', data);
      await complete('Reward saved.');
    }));
}

function redeemDialog(id) {
  const reward = workspace.rewards.find(item => item.id === id);
  if (!reward) return;
  const requestId = crypto.randomUUID();
  showDialog('Redeem reward', element('p', '', `Spend ${reward.cost} points on ${reward.name}?`),
    form([], 'Confirm redemption', async () => {
      await api(`rewards/${id}/redeem`, { requestId, cost: reward.cost });
      await complete('Reward redeemed.');
    }));
}

function collectDialog(id) {
  const parcel = workspace.parcels.find(item => item.id === id);
  if (!parcel) return;
  showDialog('Confirm collection', element('p', '',
    `Confirm the handover of ${parcel.tracking} and record the ${currency.format(parcel.fee_cents / 100)} desk fee.`),
    form([], 'Record collection', async () => {
      await api(`parcels/${id}/collect`, {});
      await complete('Collection recorded. A receipt is available.');
    }));
}

async function complete(text) {
  await refresh();
  if (dialog.open) dialog.close();
  message(notice, text);
}

function navigate(next) {
  view = next;
  message(notice);
  render();
  const title = content.querySelector('h1');
  title.tabIndex = -1;
  title.focus();
}

const actions = {
  navigate, track: () => trackDialog(), 'sample-track': () => trackDialog(true),
  close: () => { if (!dialogBusy) dialog.close(); },
  'sign-in': () => accountDialog(false), register: () => accountDialog(true),
  details: parcelDialog, receipt: receiptDialog, print: () => window.print(),
  'add-parcel': addParcelDialog, 'add-reward': () => rewardDialog(), 'edit-reward': rewardDialog,
  collect: collectDialog, redeem: redeemDialog,
  'customer-id': () => showDialog('Your customer ID',
    element('p', '', 'Give this ID to desk staff so they can assign a parcel to your account.'),
    ...revealValue('Customer ID', workspace.profile.id)),
  demo: async () => {
    await api('demo', {});
    view = 'overview';
    await complete('Demo workspace created. Use Staff view to manage this workspace.');
  },
  switch: async () => {
    await api('demo/switch', {});
    view = 'overview';
    await complete('Demo role changed.');
  },
  'sign-out': async () => {
    await api('sign-out', {});
    view = 'overview';
    await complete('Signed out.');
  },
  request: async id => {
    await api(`parcels/${id}/request`, {});
    await complete('Pickup requested. Bring your tracking number to the desk.');
  },
  retry: refresh
};

dialog.addEventListener('cancel', event => { if (dialogBusy) event.preventDefault(); });
dialog.addEventListener('close', () => {
  dialogContent.replaceChildren();
  message(dialogNotice);
});
document.addEventListener('click', async event => {
  const control = event.target.closest('button[data-action]');
  if (!control || busy || dialogBusy) return;
  const run = actions[control.dataset.action];
  if (!run) return;
  busy = true;
  control.disabled = true;
  try {
    await run(control.dataset.id);
  } catch (error) {
    message(dialog.open ? dialogNotice : notice, error.message, true);
  } finally {
    control.disabled = false;
    busy = false;
  }
});

refresh().catch(error => {
  message(notice, error.message, true);
  content.replaceChildren(button('Retry', 'retry'));
  content.setAttribute('aria-busy', 'false');
});
