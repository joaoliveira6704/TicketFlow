// Small helpers to build elements. Strings always become text nodes, never HTML,
// so names typed by other users can't inject markup.

/**
 * h('p', { class: 'muted', onclick: fn }, 'text', otherElement)
 * null, undefined and false children are skipped.
 */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (value === true) element.setAttribute(name, '');
    else element.setAttribute(name, value);
  }
  element.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return element;
}

export function toast(message, bad = false) {
  const element = h('div', { class: bad ? 'toast bad' : 'toast' }, message);
  document.querySelector('#toasts').append(element);
  setTimeout(() => element.remove(), bad ? 7000 : 4000);
}

/** Runs an action from a button or form: disables it meanwhile and shows errors. */
export async function run(button, action) {
  if (button) button.disabled = true;
  try {
    await action();
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

export const button = (text, action, props = {}) => (
  h('button', { type: 'button', ...props, onclick: (e) => run(e.currentTarget, action) }, text)
);

/** A labelled field. `options` turns it into a select. */
export function field(label, name, { options, wide, ...props } = {}) {
  let control;
  if (options) {
    control = h('select', { name, ...props }, options.map(([value, text]) => h('option', { value }, text)));
  } else if (props.type === 'textarea') {
    control = h('textarea', { ...props, name, type: null });
  } else {
    control = h('input', { name, ...props });
  }
  return h('label', { class: wide ? 'wide' : null }, label, control);
}

/** A form that calls `submit(values)` with its non-empty fields. */
export function form(fields, submitText, submit) {
  return h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      const values = Object.fromEntries([...new FormData(e.currentTarget)].filter(([, value]) => value !== ''));
      run(e.submitter, () => submit(values));
    },
  }, fields, h('button', { class: 'primary' }, submitText));
}

const money = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
export const euros = (cents) => money.format(cents / 100);
/** "12.50" typed by a person -> 1250 */
export const cents = (value) => Math.round(Number(value) * 100);

export const date = (value) => new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

const TONES = {
  confirmed: 'ok', valid: 'ok', succeeded: 'ok', published: 'ok',
  pending: 'warn', draft: 'warn', refunded: 'warn',
  cancelled: 'bad', failed: 'bad',
};
export const badge = (status) => h('span', { class: `badge ${TONES[status] ?? ''}` }, status);
