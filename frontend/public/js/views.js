// One async function per tab. Each returns the elements to show; `refresh` renders it again.
import {
  api, del, eventNames, get, getUser, graphql, patch, post, setSession,
} from './api.js';
import {
  badge, button, cents, date, euros, field, form, h, toast,
} from './dom.js';

const CATEGORIES = ['music', 'comedy', 'theatre', 'dance', 'circus', 'gallery', 'rally',
  'sports', 'festival', 'conference', 'cinema', 'family', 'other'];
const CARDS = [
  ['4242424242424242', 'Card that is approved'],
  ['4000000000000002', 'Card that is declined'],
  ['4000000000009995', 'Card without funds'],
];

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Orders, Payments and Tickets talk through RabbitMQ, so results take a moment. */
async function waitFor(check, attempts = 20) {
  for (let i = 0; i < attempts; i += 1) {
    if (await check()) return true;
    await sleep(500);
  }
  return false;
}

// ---------- events ----------

const EVENTS_QUERY = `query ($q: String, $category: Category, $from: DateTime) {
  events(q: $q, category: $category, from: $from, status: published, limit: 50) {
    id title description category startsAt venue { name city }
    ticketTypes { id name price availableSeats soldOut }
  }
}`;
let search = {};

export async function events(refresh, go) {
  const { events: found } = await graphql(EVENTS_QUERY, { ...search, from: new Date().toISOString() });
  const searchForm = form([
    field('Title', 'q', { value: search.q }),
    field('Category', 'category', { options: [['', 'All'], ...CATEGORIES.map((c) => [c, c])] }),
  ], 'Search', (values) => { search = values; return refresh(); });
  searchForm.elements.category.value = search.category ?? '';

  return [
    h('h1', {}, 'Events'),
    h('div', { class: 'card' }, searchForm),
    found.length === 0 && h('p', { class: 'muted' }, 'No upcoming events match this search.'),
    found.map((event) => eventCard(event, refresh, go)),
  ];
}

function eventCard(event, refresh, go) {
  const reserve = async (values) => {
    if (!getUser()) throw new Error('Log in to reserve tickets.');
    const items = Object.entries(values)
      .map(([ticketTypeId, quantity]) => ({ ticketTypeId, quantity: Number(quantity) }))
      .filter((item) => item.quantity > 0);
    if (!items.length) throw new Error('Choose at least one ticket.');
    try {
      const order = await post('/orders', { eventId: event.id, items });
      toast(`Seats held for 10 minutes. Total ${euros(order.total)}.`);
      go('orders');
    } catch (err) {
      if (err.code === 'SOLD_OUT') await refresh();
      throw err;
    }
  };
  return h('article', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', {}, event.title), h('span', { class: 'muted small' }, event.category)),
    h('p', { class: 'muted' }, `${date(event.startsAt)}, ${event.venue.name}, ${event.venue.city}`),
    h('p', {}, event.description),
    event.ticketTypes.length === 0
      ? h('p', { class: 'muted' }, 'Tickets are not on sale yet.')
      : form(event.ticketTypes.map((type) => field(
        `${type.name}, ${euros(type.price)} (${type.soldOut ? 'sold out' : `${type.availableSeats} left`})`,
        type.id,
        { type: 'number', min: 0, max: 10, value: 0, disabled: type.soldOut },
      )), 'Reserve', reserve));
}

// ---------- orders and payments ----------

export async function orders(refresh, go) {
  const [mine, payments] = await Promise.all([get('/orders'), get('/payments')]);
  const names = await eventNames(mine.map((order) => order.eventId));
  return [
    h('h1', {}, 'My orders'),
    mine.length === 0 && h('p', { class: 'muted' }, 'You have no orders. Reserve seats in Events.'),
    mine.map((order) => orderCard(order, payments.filter((p) => p.orderId === order.id), names, refresh, go)),
  ];
}

function orderCard(order, payments, names, refresh, go) {
  // The deadline is about refunds: an unpaid reservation can always be dropped
  const cancellable = order.status === 'pending'
    || (order.status === 'confirmed' && (!order.cancelUntil || new Date(order.cancelUntil) > new Date()));
  const payable = order.status === 'pending' && new Date(order.expiresAt) > new Date();

  const pay = async ({ cardNumber }) => {
    const payment = await post('/payments', { orderId: order.id, cardNumber });
    const settled = await waitFor(async () => (await get(`/orders/${order.id}`)).status !== 'pending');
    if (payment.status === 'failed') {
      toast(`Payment failed: ${payment.providerResponse.reason}. The seats were released.`, true);
      return refresh();
    }
    if (!settled) {
      toast('Paid, but the order is not confirmed yet. Check again in a moment.', true);
      return refresh();
    }
    const issued = await waitFor(async () => (await get('/tickets')).some((t) => t.orderId === order.id));
    toast(issued ? 'Paid. Your tickets are ready.' : 'Paid. Your tickets are still being issued.');
    return go('tickets');
  };
  const cancel = async () => {
    await del(`/orders/${order.id}`);
    const paid = payments.some((p) => p.status === 'succeeded');
    if (paid) await waitFor(async () => (await get('/payments')).some((p) => p.orderId === order.id && p.status === 'refunded'));
    toast(paid ? 'Order cancelled and refunded.' : 'Order cancelled.');
    await refresh();
  };

  return h('article', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', {}, names.event(order.eventId)), badge(order.status)),
    h('p', { class: 'mono muted' }, order.id),
    order.items.map((item) => h('p', { class: 'num' }, `${item.quantity} × ${names.type(item.ticketTypeId)} at ${euros(item.unitPrice)}`)),
    h('p', { class: 'num' }, h('strong', {}, `Total ${euros(order.total)}`)),
    payments.map((p) => h('p', { class: 'small' }, `Payment of ${euros(p.amount)}: `, badge(p.status),
      p.status === 'failed' && button('Remove', async () => { await del(`/payments/${p.id}`); await refresh(); }))),
    payable && h('p', { class: 'small muted' }, `Seats held until ${date(order.expiresAt)}`),
    order.status === 'confirmed' && order.cancelUntil && h('p', { class: 'small muted' },
      cancellable ? `You can cancel and be refunded until ${date(order.cancelUntil)}`
        : `Cancellations closed on ${date(order.cancelUntil)}`),
    ['pending', 'confirmed'].includes(order.status) && h('details', {}, h('summary', {}, 'Invoice details'), form([
      field('Name', 'billingName', { value: order.billingName, minlength: 2, maxlength: 120 }),
      field('Tax number', 'billingTaxId', { value: order.billingTaxId, minlength: 5, maxlength: 20, pattern: '[A-Za-z0-9]+' }),
    ], 'Save', async (values) => {
      await patch(`/orders/${order.id}`, values);
      toast('Invoice details saved.');
      await refresh();
    })),
    h('div', { class: 'row' },
      payable && form([field('Test card', 'cardNumber', { options: CARDS })], `Pay ${euros(order.total)}`, pay),
      cancellable && button('Cancel order', cancel)));
}

// ---------- tickets ----------

function qrImage(code) {
  const qr = window.qrcode(0, 'M'); // 0: smallest size that fits
  qr.addData(code);
  qr.make();
  return h('img', { class: 'qr', src: qr.createDataURL(4, 0), alt: `QR code of ticket ${code}` });
}

export async function tickets(refresh) {
  const mine = await get('/tickets');
  const names = await eventNames(mine.map((ticket) => ticket.eventId));
  return [
    h('h1', {}, 'My tickets'),
    mine.length === 0 && h('p', { class: 'muted' }, 'Tickets appear here after you pay for an order.'),
    h('div', { class: 'grid' }, mine.map((ticket) => h('article', { class: ticket.status === 'valid' ? 'card' : 'card spent' },
      h('div', { class: 'row between' }, h('h2', {}, names.event(ticket.eventId)), badge(ticket.status)),
      h('p', { class: 'muted' }, names.type(ticket.ticketTypeId)),
      qrImage(ticket.code),
      h('p', { class: 'mono' }, ticket.code),
      ticket.usedAt && h('p', { class: 'small muted' }, `Used ${date(ticket.usedAt)}`),
      ticket.status === 'valid'
        ? form([field('Who will use it', 'holderName', {
          value: ticket.holderName, required: true, minlength: 2, maxlength: 120,
        })], 'Save', async (values) => {
          await patch(`/tickets/${ticket.code}`, values);
          toast('Name saved.');
        })
        : button('Delete', async () => { await del(`/tickets/${ticket.code}`); await refresh(); })))),
  ];
}

// ---------- notifications ----------

export async function notifications(refresh) {
  const mine = await get('/notifications?limit=50');
  return [
    h('h1', {}, 'Notifications'),
    mine.length === 0 && h('p', { class: 'muted' }, 'Nothing yet. Reserving, paying and cancelling all notify you.'),
    mine.map((n) => h('article', { class: n.readAt ? 'card' : 'card unread' },
      h('div', { class: 'row between' }, h('h2', {}, n.subject), h('span', { class: 'small muted' }, date(n.createdAt))),
      h('p', {}, n.message),
      h('div', { class: 'row' },
        !n.readAt && button('Mark as read', async () => { await patch(`/notifications/${n.id}`, { read: true }); await refresh(); }),
        button('Delete', async () => { await del(`/notifications/${n.id}`); await refresh(); })))),
  ];
}

// ---------- organizer ----------

export async function organizer(refresh) {
  const user = getUser();
  const [all, venues] = await Promise.all([get('/events?limit=100'), get('/events/venues?limit=100')]);
  const mine = all.filter((event) => user.role === 'admin' || event.organizerId === user.id);
  const cards = await Promise.all(mine.map(async (event) => {
    const [types, stats] = await Promise.all([
      get(`/events/${event.id}/ticket-types`), get(`/orders/stats?eventId=${event.id}`),
    ]);
    return managedEvent(event, types, stats, refresh);
  }));

  const create = async ({
    startsAt, endsAt, cancelUntil, ...values
  }) => {
    await post('/events', {
      ...values,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      cancelUntil: cancelUntil ? new Date(cancelUntil).toISOString() : null,
    });
    toast('Draft created. Add ticket types, then publish it.');
    await refresh();
  };
  return [
    h('h1', {}, user.role === 'admin' ? 'All events' : 'My events'),
    h('details', { class: 'card' }, h('summary', {}, 'Create an event'),
      venues.length === 0
        ? h('p', {}, 'An admin has to create a venue first.')
        : form([
          field('Title', 'title', { required: true, minlength: 3 }),
          field('Category', 'category', { options: CATEGORIES.map((c) => [c, c]) }),
          field('Venue', 'venueId', { options: venues.map((v) => [v.id, `${v.name} (${v.capacity} seats)`]) }),
          field('Starts', 'startsAt', { type: 'datetime-local', required: true }),
          field('Ends', 'endsAt', { type: 'datetime-local', required: true }),
          field('Cancel until (empty: until it starts)', 'cancelUntil', { type: 'datetime-local' }),
          field('Description', 'description', { type: 'textarea', wide: true, required: true, minlength: 10 }),
        ], 'Create draft', create)),
    mine.length === 0 && h('p', { class: 'muted' }, 'You have no events yet.'),
    cards,
  ];
}

function managedEvent(event, types, stats, refresh) {
  const open = ['draft', 'published'].includes(event.status);
  const url = `/events/${event.id}`;
  const change = (method, path, body, message) => async () => {
    await api(method, path, body);
    toast(message);
    await refresh();
  };
  return h('article', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', {}, event.title), badge(event.status)),
    h('p', { class: 'muted' }, `${date(event.startsAt)}, ${event.venue.name}`),
    h('p', { class: 'small muted' }, `Customers can cancel until ${date(event.cancelUntil ?? event.startsAt)}`),
    h('p', { class: 'num' }, `${stats.ticketsSold} tickets sold, ${euros(stats.revenueCents)}. `,
      h('span', { class: 'muted small' }, `Orders: ${stats.confirmedOrders} confirmed, ${stats.pendingOrders} pending, `
        + `${stats.cancelledOrders} cancelled, ${stats.expiredOrders} expired`)),
    types.length > 0 && h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Ticket type', 'Price', 'Available', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, types.map((type) => h('tr', {},
        h('td', {}, type.name),
        h('td', { class: 'num' }, euros(type.price)),
        h('td', { class: 'num' }, `${type.availableSeats} of ${type.capacity}`),
        h('td', {}, open && button('Delete', change('DELETE', `${url}/ticket-types/${type.id}`, undefined, 'Ticket type deleted.')))))))),
    open && h('h3', {}, 'Add a ticket type'),
    open && form([
      field('Name', 'name', { required: true, minlength: 2 }),
      field('Price in €', 'price', { type: 'number', min: 0, step: '0.01', required: true }),
      field('Seats', 'capacity', { type: 'number', min: 1, required: true }),
    ], 'Add', ({ name, price, capacity }) => (
      change('POST', `${url}/ticket-types`, { name, price: cents(price), capacity: Number(capacity) }, 'Ticket type added.')()
    )),
    open && h('div', { class: 'row' },
      event.status === 'draft' && button('Publish', change('PATCH', url, { status: 'published' }, 'Event published.')),
      event.status === 'draft' && button('Delete draft', change('DELETE', url, undefined, 'Draft deleted.')),
      event.status === 'published' && button('Cancel event', async () => {
        if (!window.confirm(`Cancel "${event.title}"? This can't be undone.`)) return;
        await change('PATCH', url, { status: 'cancelled' }, 'Event cancelled. Customers are notified and refunded.')();
      })));
}

// ---------- entrance ----------

export async function entrance() {
  const result = h('div', {});
  const show = (title, status, ticket) => result.replaceChildren(h('div', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', {}, title), badge(status)),
    ticket && h('p', { class: 'mono' }, ticket.code),
    ticket?.usedAt && h('p', { class: 'muted' }, `Used ${date(ticket.usedAt)}`)));

  const validate = async ({ code }) => {
    const path = `/tickets/${encodeURIComponent(code.trim())}`;
    try {
      show('Let them in', 'valid', await patch(`${path}/validate`));
    } catch (err) {
      if (err.code === 'NOT_FOUND') return show('Unknown ticket', 'failed');
      if (err.code !== 'TICKET_ALREADY_USED') throw err;
      const ticket = await get(path);
      show('Do not let them in', ticket.status, ticket);
    }
  };
  return [
    h('h1', {}, 'Entrance'),
    h('p', { class: 'muted' }, 'A ticket is accepted once. Validate the same code twice to see it refused.'),
    h('div', { class: 'card' }, form([field('Ticket code', 'code', { required: true, autocomplete: 'off' })], 'Validate', validate)),
    result,
  ];
}

// ---------- admin ----------

export async function admin(refresh) {
  const [users, venues] = await Promise.all([get('/users?limit=100'), get('/events/venues?limit=100')]);
  const self = getUser().id;
  return [
    h('h1', {}, 'Admin'),
    h('section', { class: 'card' }, h('h2', {}, `Users (${users.total})`), h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Name', 'Email', 'Role', 'Account'].map((t) => h('th', {}, t)))),
      h('tbody', {}, users.items.map((user) => userRow(user, user.id === self, refresh)))))),
    h('section', { class: 'card' }, h('h2', {}, 'Venues'), h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Name', 'City', 'Seats', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, venues.map((venue) => h('tr', {},
        h('td', {}, venue.name), h('td', {}, venue.city), h('td', { class: 'num' }, venue.capacity),
        h('td', {}, button('Delete', async () => { await del(`/events/venues/${venue.id}`); await refresh(); }))))))),
    h('h3', {}, 'Add a venue'),
    form([
      field('Name', 'name', { required: true, minlength: 2 }),
      field('Address', 'address', { required: true, minlength: 3 }),
      field('City', 'city', { required: true, minlength: 2 }),
      field('Seats', 'capacity', { type: 'number', min: 1, required: true }),
    ], 'Add', async (values) => {
      await post('/events/venues', { ...values, capacity: Number(values.capacity) });
      toast('Venue added.');
      await refresh();
    })),
  ];
}

function userRow(user, isSelf, refresh) {
  const role = h('select', {
    'aria-label': `Role of ${user.name}`,
    disabled: isSelf,
    onchange: async () => {
      try {
        await patch(`/users/${user.id}/role`, { role: role.value });
        toast(`${user.name} is now ${role.value}.`);
      } catch (err) {
        toast(err.message, true);
        await refresh();
      }
    },
  }, ['customer', 'organizer', 'admin'].map((r) => h('option', { value: r }, r)));
  role.value = user.role;
  return h('tr', {}, h('td', {}, user.name), h('td', {}, user.email), h('td', {}, role),
    h('td', {}, isSelf ? h('span', { class: 'muted' }, 'you') : h('div', { class: 'row' }, button(user.active ? 'Deactivate' : 'Activate', async () => {
      await patch(`/users/${user.id}/status`, { active: !user.active });
      await refresh();
    }), button('Delete', async () => {
      if (!window.confirm(`Delete the account of ${user.name}? This can't be undone.`)) return;
      await del(`/users/${user.id}`);
      await refresh();
    }))));
}

// ---------- account ----------

export async function account(refresh, go) {
  const me = await get('/users/me');
  return [
    h('h1', {}, 'My account'),
    h('div', { class: 'card' }, h('p', { class: 'muted' }, me.email), form([
      field('Name', 'name', { value: me.name, required: true }),
    ], 'Save', async (values) => {
      await patch('/users/me', values);
      toast('Name saved.');
    })),
    me.role !== 'admin' && h('div', { class: 'card' },
      h('p', {}, 'Deleting your account removes your personal data. Orders and tickets already bought are not refunded.'),
      button('Delete my account', async () => {
        if (!window.confirm("Delete your account? This can't be undone.")) return;
        await del('/users/me');
        setSession(null);
        toast('Your account was deleted.');
        go('events');
      })),
  ];
}

// ---------- login ----------

const DEMO_PASSWORD = 'Password123!'; // the seeded demo accounts, see README
const DEMO_USERS = ['customer', 'organizer', 'admin'];

export async function login(refresh, go, onLogin) {
  const enter = async (credentials) => onLogin(await post('/users/auth/login', credentials));
  const email = () => field('Email', 'email', { type: 'email', required: true, autocomplete: 'username' });
  return [
    h('h1', {}, 'Log in'),
    h('div', { class: 'card' }, h('p', {}, 'Demo accounts'), h('div', { class: 'row' }, DEMO_USERS.map((name) => (
      button(`Enter as ${name}`, () => enter({ email: `${name}@ticketflow.dev`, password: DEMO_PASSWORD }))
    )))),
    h('div', { class: 'card' }, form([
      email(),
      field('Password', 'password', { type: 'password', required: true, autocomplete: 'current-password' }),
    ], 'Log in', enter)),
    h('details', { class: 'card' }, h('summary', {}, 'Create an account'), form([
      field('Name', 'name', { required: true, autocomplete: 'name' }),
      email(),
      field('Password (8 or more characters)', 'password', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' }),
    ], 'Create account', async (values) => {
      await post('/users/auth/register', values);
      await enter({ email: values.email, password: values.password });
    })),
  ];
}
