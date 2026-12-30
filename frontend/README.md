# frontend

A small web app to try every TicketFlow service by hand. Plain HTML, CSS and JavaScript modules: no framework and no build step.

`docker compose up -d --build` serves it at **http://localhost/**, behind the same gateway as the API, so there is no CORS to configure.

| Tab | Who | Services it exercises |
| --- | --- | --- |
| Events | everyone | Events (GraphQL), Orders (reserve) |
| Orders | logged in | Orders, Payments, Events |
| Tickets | logged in | Tickets, with QR codes |
| Notifications | logged in | Notifications |
| Organizer | organizer, admin | Events (REST), Orders (stats) |
| Entrance | organizer, admin | Tickets (validate) |
| Admin | admin | Users, Events (venues) |
| Account | logged in | Users (change name, delete account) |

The **Requests** panel lists each API call with its status, duration and correlation id. Search for that id in the logs of any service:

```bash
docker compose logs | grep <correlationId>
```

| File | What |
| --- | --- |
| `public/js/api.js` | `fetch` wrapper: token, errors, request log |
| `public/js/dom.js` | Element helpers. Text is never inserted as HTML |
| `public/js/views.js` | One function per tab |
| `public/js/main.js` | Session, tabs and routing |
| `public/vendor/qrcode.js` | [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.5.2, MIT |
