// Every call goes to the gateway that served this page (/api/...).
import { h } from './dom.js';

const STORAGE_KEY = 'ticketflow.session';
const MAX_LOG_ROWS = 100;

// sessionStorage: the token is gone when the tab is closed
let session = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');

export const getUser = () => session?.user ?? null;

export function setSession(next) {
  session = next;
  if (next) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  else sessionStorage.removeItem(STORAGE_KEY);
}

let calls = 0;
function logRequest({ method, path, status, ms, correlationId }) {
  calls += 1;
  document.querySelector('#log-count').textContent = calls;
  const rows = document.querySelector('#log-rows');
  rows.prepend(h('tr', {},
    h('td', { class: 'small' }, new Date().toLocaleTimeString('en-GB')),
    h('td', { class: 'mono' }, `${method} ${path}`),
    h('td', {}, h('span', { class: `badge ${status && status < 400 ? 'ok' : 'bad'}` }, status || 'no answer')),
    h('td', { class: 'num' }, Math.round(ms)),
    h('td', { class: 'mono' }, correlationId)));
  if (rows.children.length > MAX_LOG_ROWS) rows.lastChild.remove();
}

/** Resolves with the JSON body (null for 204). Rejects with the message of our error body. */
export async function api(method, path, body) {
  const correlationId = crypto.randomUUID?.() ?? String(Math.random()).slice(2);
  const headers = { 'X-Correlation-Id': correlationId };
  if (session) headers.Authorization = `Bearer ${session.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const start = performance.now();
  const finish = (status) => logRequest({ method, path, status, ms: performance.now() - start, correlationId });
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body && JSON.stringify(body) });
  } catch {
    finish(0);
    throw new Error('The gateway did not answer. Is the stack running?');
  }
  finish(res.status);

  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.ok) return data;

  // 401 with a token means it expired or the user was disabled. (A wrong password is also 401.)
  const code = data?.error?.code;
  if (res.status === 401 && session && code !== 'INVALID_CREDENTIALS') {
    setSession(null);
    dispatchEvent(new Event('session-ended'));
    throw new Error('Your session ended. Log in again.');
  }
  const error = new Error(data?.error?.message ?? `The service answered ${res.status}`);
  error.code = code;
  throw error;
}

export const get = (path) => api('GET', path);
export const post = (path, body) => api('POST', path, body);
export const patch = (path, body) => api('PATCH', path, body);
export const del = (path) => api('DELETE', path);

export async function graphql(query, variables) {
  const { data, errors } = await post('/events/graphql', { query, variables });
  if (errors?.length) throw new Error(errors[0].message);
  return data;
}

/**
 * Names for the ids that Orders and Tickets return, in one GraphQL query.
 * Events hidden from the caller (cancelled) fall back to a short id.
 */
export async function eventNames(eventIds) {
  const ids = [...new Set(eventIds)];
  const titles = new Map();
  const types = new Map();
  if (ids.length) {
    const params = ids.map((_, i) => `$e${i}: ID!`).join(', ');
    const fields = ids.map((_, i) => `e${i}: event(id: $e${i}) { id title ticketTypes { id name } }`).join(' ');
    const variables = Object.fromEntries(ids.map((id, i) => [`e${i}`, id]));
    const data = await graphql(`query (${params}) { ${fields} }`, variables);
    for (const event of Object.values(data).filter(Boolean)) {
      titles.set(event.id, event.title);
      for (const type of event.ticketTypes) types.set(type.id, type.name);
    }
  }
  return {
    event: (id) => titles.get(id) ?? `Event ${id.slice(0, 8)} (cancelled or removed)`,
    type: (id) => types.get(id) ?? `Ticket type ${id.slice(0, 8)}`,
  };
}
