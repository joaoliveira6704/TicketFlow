// Session, tabs and routing (#events, #orders...).
import { getUser, setSession } from './api.js';
import { h, toast } from './dom.js';
import * as views from './views.js';

const any = () => true;
const loggedIn = (user) => Boolean(user);
const staff = (user) => ['organizer', 'admin'].includes(user?.role);

const TABS = [
  ['events', 'Events', any],
  ['orders', 'Orders', loggedIn],
  ['tickets', 'Tickets', loggedIn],
  ['notifications', 'Notifications', loggedIn],
  ['organizer', 'Organizer', staff],
  ['entrance', 'Entrance', staff],
  ['admin', 'Admin', (user) => user?.role === 'admin'],
  ['account', 'Account', loggedIn],
];

const view = document.querySelector('#view');
let rendering = 0;

const go = (tab) => {
  if (location.hash === `#${tab}`) render();
  else location.hash = tab;
};

function currentTab() {
  const wanted = location.hash.slice(1);
  if (wanted === 'login' && !getUser()) return 'login';
  return TABS.find(([id, , allowed]) => id === wanted && allowed(getUser()))?.[0] ?? 'events';
}

function renderHeader(tab) {
  const user = getUser();
  document.querySelector('#tabs').replaceChildren(...TABS
    .filter(([, , allowed]) => allowed(user))
    .map(([id, label]) => h('a', { href: `#${id}`, 'aria-current': id === tab && 'page' }, label)));
  document.querySelector('#session').replaceChildren(...(user
    ? [h('span', { class: 'small' }, `${user.name} (${user.role})`),
      h('button', { type: 'button', onclick: () => { setSession(null); go('events'); } }, 'Log out')]
    : [h('button', { type: 'button', class: 'primary', onclick: () => go('login') }, 'Log in')]));
}

async function render() {
  rendering += 1;
  const id = rendering;
  const tab = currentTab();
  renderHeader(tab);
  let content;
  try {
    content = await views[tab](render, go, ({ token, user }) => {
      setSession({ token, user });
      go('events');
    });
  } catch (err) {
    toast(err.message, true);
    content = [h('p', {}, 'This page could not be loaded. '), h('button', { type: 'button', onclick: render }, 'Try again')];
  }
  // The user may have opened another tab while this one was loading
  if (id === rendering) view.replaceChildren(...content.flat().filter(Boolean));
}

addEventListener('hashchange', render);
addEventListener('session-ended', () => go('login'));
render();
