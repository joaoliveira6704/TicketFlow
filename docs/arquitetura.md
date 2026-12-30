# TicketFlow: como funciona

Guia técnico da aplicação: o que faz cada microserviço, como comunicam, onde ficam os dados e o que acontece quando algo falha. Para instalar e executar, ver o [README](../README.md). Para os problemas que surgiram e como foram resolvidos, ver [dificuldades.md](dificuldades.md).

**Índice**

1. [A aplicação em resumo](#1-a-aplicação-em-resumo)
2. [Visão geral da arquitetura](#2-visão-geral-da-arquitetura)
3. [O caminho de um pedido](#3-o-caminho-de-um-pedido)
4. [Os microserviços](#4-os-microserviços)
5. [Fluxos principais](#5-fluxos-principais)
6. [Comunicação entre serviços](#6-comunicação-entre-serviços)
7. [Consistência e concorrência](#7-consistência-e-concorrência)
8. [Segurança](#8-segurança)
9. [Infraestrutura e alta disponibilidade](#9-infraestrutura-e-alta-disponibilidade)
10. [Logging](#10-logging)
11. [Documentação da API e testes](#11-documentação-da-api-e-testes)
12. [Limitações conhecidas](#12-limitações-conhecidas)

## 1. A aplicação em resumo

O TicketFlow vende bilhetes digitais para eventos. Há três papéis:

| Papel | O que faz |
| --- | --- |
| Cliente (`customer`) | Pesquisa eventos, reserva, paga, recebe bilhetes com QR, cancela |
| Organizador (`organizer`) | Cria eventos e tipos de bilhete, vê as vendas, valida bilhetes à entrada |
| Administrador (`admin`) | Gere utilizadores, papéis e recintos; pode gerir qualquer evento |

O percurso central é este: o cliente **reserva** lugares, que ficam retidos 10 minutos; **paga**; a encomenda é **confirmada**; os **bilhetes** são emitidos; à entrada, cada bilhete é **validado uma única vez**.

## 2. Visão geral da arquitetura

```mermaid
flowchart LR
    C[Browser / Postman] -->|HTTP + JWT| GW[Traefik<br/>API Gateway]
    GW -.->|verifica o JWT| U
    GW --> F[Frontend<br/>nginx]
    GW --> U[Users<br/>Node.js]
    GW --> E[Events<br/>Node.js · REST + GraphQL]
    GW --> O[Orders<br/>Go]
    GW --> P[Payments<br/>Node.js]
    GW --> T[Tickets<br/>Go]
    GW --> N[Notifications<br/>Node.js]

    O -->|REST: reservar lugares| E
    P -->|REST: valor da encomenda| O

    E -->|publica| MQ[(RabbitMQ)]
    O <-->|publica e consome| MQ
    P <-->|publica e consome| MQ
    T <-->|publica e consome| MQ
    MQ -->|consome| N

    U --- PG1[(PostgreSQL<br/>users)]
    E --- PG2[(PostgreSQL<br/>events)]
    O --- PG3[(PostgreSQL<br/>orders)]
    T --- PG4[(PostgreSQL<br/>tickets)]
    P --- M1[(MongoDB<br/>payments)]
    N --- M2[(MongoDB<br/>notifications)]
```

Quatro regras orientam o desenho:

- **Uma só entrada.** Os clientes só falam com o Traefik.
- **Cada serviço é dono dos seus dados.** Nenhum serviço lê a base de dados de outro: pede por REST ou reage a um evento.
- **Poucas chamadas síncronas.** Só existem duas entre serviços. O resto passa pelo RabbitMQ, para que a falha de um serviço não bloqueie os outros.
- **Serviços sem estado.** Nada fica em memória entre pedidos, por isso qualquer réplica responde a qualquer pedido.

### Porquê estes serviços

A divisão segue as áreas do negócio (*Decompose by Business Capability*). Cada uma muda, escala e falha de forma diferente:

- **Events** recebe a maior parte das leituras; **Orders** recebe os picos de compra.
- **Tickets** está separado de Orders porque o seu pico é à hora do evento, e a entrada no recinto não deve depender das vendas.
- **Payments** está isolado porque tem regras próprias e o fornecedor simulado pode um dia ser substituído por um real.
- **Notifications** pode parar sem impedir nenhuma compra.

### Camadas dentro de cada serviço

| Camada | Node (`src/`) | Go (`internal/`) | Responsabilidade |
| --- | --- | --- | --- |
| Rotas | `routes/` | `routes/` | Liga URI e método ao controlador |
| Controladores | `controllers/` | `handlers/` | Valida a entrada, chama o serviço, define o código HTTP |
| Serviços | `services/` | `services/` | Regras de negócio |
| Modelos | `models/` | `models/` | Único sítio com acesso à base de dados |

À parte ficam `middlewares/` (identidade, correlação, erros), `config/` (ambiente, ligações) e `messaging/` (RabbitMQ).

## 3. O caminho de um pedido

```mermaid
sequenceDiagram
    actor C as Cliente
    participant GW as Traefik
    participant U as Users
    participant S as Serviço de destino
    C->>GW: GET /api/orders (Authorization: Bearer ...)
    GW->>U: GET /api/users/auth/verify
    U->>U: valida o JWT e lê o utilizador na BD
    alt token válido
        U-->>GW: 200 + X-User-Id, X-User-Role
        GW->>S: GET /api/orders + X-User-Id, X-User-Role
        S-->>C: resposta
    else token inválido, expirado ou conta desativada
        U-->>GW: 401
        GW-->>C: 401
    end
```

1. O Traefik escolhe o destino pelo prefixo: `/api/users`, `/api/events`, `/api/orders`, etc.
2. Nas rotas protegidas, pergunta primeiro ao Users quem está a fazer o pedido (`forwardAuth`).
3. Substitui os cabeçalhos `X-User-Id` e `X-User-Role` pela resposta do Users. Um cliente que os tente falsificar não consegue nada.
4. Sem token, o pedido segue como anónimo. Cada serviço decide o que um anónimo pode fazer: ver eventos sim, ver encomendas não (401).

O login, o registo, a documentação e o frontend não passam pela verificação.

Todos os serviços devolvem os erros no mesmo formato:

```json
{ "error": { "code": "SOLD_OUT", "message": "Not enough seats available" } }
```

## 4. Os microserviços

| Serviço | Tecnologia | Base de dados | Interfaces |
| --- | --- | --- | --- |
| users | Node.js 22 + Express 5 | PostgreSQL | REST |
| events | Node.js 22 + Express 5 + Apollo Server 6 | PostgreSQL | REST + GraphQL |
| orders | Go 1.27 + Gin | PostgreSQL | REST |
| tickets | Go 1.27 + Gin | PostgreSQL | REST |
| payments | Node.js 24 + Express 5 | MongoDB | REST |
| notifications | Node.js 22 + Express 5 | MongoDB | REST + consumidor RabbitMQ |

### 4.1 Users

**Responsabilidade:** contas, login, emissão e verificação do JWT, papéis.

| Método e caminho | Quem | O que faz |
| --- | --- | --- |
| `POST /api/users/auth/register` | todos | Cria uma conta, sempre como `customer` |
| `POST /api/users/auth/login` | todos | Devolve o JWT, válido 1 hora |
| `GET /api/users/auth/verify` | Traefik | Verifica o token |
| `GET`, `PATCH`, `DELETE /api/users/me` | autenticado | Ver, mudar o nome, eliminar a conta |
| `PATCH /api/users/me/password` | autenticado | Mudar a palavra-passe |
| `GET /api/users`, `GET /api/users/{id}` | admin | Listar e consultar |
| `PATCH /api/users/{id}/role` | admin | Mudar o papel |
| `PATCH /api/users/{id}/status` | admin | Desativar ou reativar |
| `DELETE /api/users/{id}` | admin | Eliminar |

**Dados:** uma tabela `users`. O email é guardado em minúsculas e é único por restrição da base de dados. A palavra-passe é guardada com bcrypt (custo 10).

**Decisões a conhecer:**

- O papel vem da base de dados em cada pedido, não do token. Desativar alguém ou mudar-lhe o papel tem efeito imediato, em vez de só quando o token expirar. O custo é uma consulta ao Users em cada pedido protegido.
- Um administrador não pode mudar o próprio papel ou estado, nem eliminar-se. Assim nunca se fica sem administradores por engano.
- Eliminar uma conta apaga os dados pessoais. As encomendas e os bilhetes guardam apenas o identificador.

### 4.2 Events

**Responsabilidade:** recintos, eventos, tipos de bilhete, preços e lugares disponíveis.

| Método e caminho | Quem | O que faz |
| --- | --- | --- |
| `GET /api/events`, `GET /api/events/{id}` | todos | Pesquisar e consultar |
| `POST /api/events` | organizador, admin | Criar, em rascunho |
| `PATCH /api/events/{id}` | dono, admin | Editar, publicar, cancelar, definir `cancelUntil` |
| `DELETE /api/events/{id}` | dono, admin | Eliminar um rascunho |
| `/api/events/{id}/ticket-types[/{id}]` | leitura: todos; escrita: dono, admin | CRUD dos tipos de bilhete |
| `/api/events/venues[/{id}]` | leitura: todos; escrita: admin | CRUD dos recintos |
| `GET /api/events/venues/{id}/availability` | todos | O recinto está livre nesse dia? |
| `POST /api/events/graphql` | todos | Consultas GraphQL |
| `POST /internal/reservations`, `DELETE /internal/reservations/{orderId}` | só o Orders | Reter e devolver lugares. Não passa pelo gateway |

```mermaid
stateDiagram-v2
    [*] --> draft: criar
    draft --> published: publicar
    draft --> [*]: eliminar
    published --> cancelled: cancelar
    published --> finished: terminou (tarefa automática)
```

**Dados:** `venues`, `events`, `ticket_types`, `reservations`, `reservation_items`, `outbox`.

**Regras principais:**

- Um recinto só pode ter um evento ativo por dia. Um índice único garante-o, mesmo com várias réplicas a criar eventos ao mesmo tempo.
- A soma dos lugares dos tipos de bilhete não pode ultrapassar a lotação do recinto.
- Depois de haver lugares reservados, a data e o recinto já não mudam.
- Rascunhos e eventos cancelados devolvem 404 a quem não os pode ver, para não revelar que existem.
- Uma tarefa em cada réplica marca de minuto a minuto os eventos que já terminaram.

**GraphQL.** Serve para obter num só pedido o que em REST exigiria vários: o evento, o recinto e a disponibilidade. É só de leitura; as escritas usam REST. Os tipos de bilhete de todos os eventos da resposta são carregados numa única consulta SQL, o que evita o problema N+1.

```graphql
query {
  events(category: music, limit: 5) {
    title
    startsAt
    venue { name city }
    ticketTypes { name price availableSeats soldOut }
  }
}
```

### 4.3 Orders

**Responsabilidade:** reservas, encomendas, expiração, cancelamento e estatísticas de vendas. Está em Go porque é o serviço com os maiores picos de concorrência.

| Método e caminho | Quem | O que faz |
| --- | --- | --- |
| `POST /api/orders` | autenticado | Reserva lugares e cria a encomenda |
| `GET /api/orders`, `GET /api/orders/{id}` | dono | Histórico e detalhe |
| `PATCH /api/orders/{id}` | dono | Dados de fatura (`billingName`, `billingTaxId`) |
| `DELETE /api/orders/{id}` | dono | Cancelar |
| `GET /api/orders/stats?eventId=` | organizador, admin | Vendas de um evento |

```mermaid
stateDiagram-v2
    [*] --> pending: reservar (10 min)
    pending --> confirmed: payment.succeeded
    pending --> cancelled: payment.failed, cliente cancela ou evento cancelado
    pending --> expired: passaram 10 minutos
    confirmed --> cancelled: cliente cancela no prazo ou evento cancelado (reembolso)
```

**Dados:** `orders`, `order_items`, `outbox`, `processed_messages`, `seat_releases`, `cancelled_events`.

**Trabalho em segundo plano**, em cada réplica:

| Tarefa | Frequência | O que faz |
| --- | --- | --- |
| Expiração | 30 s | `pending` com mais de 10 minutos passa a `expired` |
| Devolução de lugares | 2 s | Devolve ao Events os lugares de encomendas canceladas ou expiradas |
| Publicação | 0,5 s | Envia para o RabbitMQ os eventos guardados na `outbox` |

O preço vem sempre do Events. O cliente envia apenas o tipo de bilhete e a quantidade.

### 4.4 Payments

**Responsabilidade:** pagamentos simulados e reembolsos.

| Método e caminho | Quem | O que faz |
| --- | --- | --- |
| `POST /api/payments` | dono da encomenda | Paga uma encomenda `pending` |
| `GET /api/payments` | autenticado | Os meus pagamentos |
| `GET /api/payments/{id}` | dono, admin | Detalhe |
| `PATCH /api/payments/{id}` | dono, admin | Só a descrição |
| `DELETE /api/payments/{id}` | dono, admin | Só pagamentos falhados |

| Cartão de teste | Resultado |
| --- | --- |
| `4242424242424242` | aprovado |
| `4000000000000002` | recusado (`card_declined`) |
| `4000000000009995` | sem saldo (`insufficient_funds`) |
| outro ou nenhum | aleatório, 90 % aprovado (`PAYMENT_SUCCESS_RATE`) |

**Dados:** coleções `payments` e `cancelled_orders`. O MongoDB justifica-se pela resposta do fornecedor, guardada tal como chega e com formato variável. Só se guardam os últimos 4 dígitos do cartão.

Um cartão recusado não é um erro: devolve 201 com o estado `failed`. Um pagamento que movimentou dinheiro não se apaga, porque é um registo financeiro. Um índice único garante no máximo um pagamento bem-sucedido por encomenda.

### 4.5 Tickets

**Responsabilidade:** emissão de bilhetes com código único e validação à entrada. Também em Go, pelos picos à hora do evento.

| Método e caminho | Quem | O que faz |
| --- | --- | --- |
| `GET /api/tickets` | autenticado | Os meus bilhetes |
| `GET /api/tickets/{code}` | dono, organizador, admin | Detalhe |
| `PATCH /api/tickets/{code}` | dono | Nome de quem vai usar o bilhete |
| `PATCH /api/tickets/{code}/validate` | organizador, admin | Validar à entrada |
| `DELETE /api/tickets/{code}` | dono | Só bilhetes usados ou cancelados |

**Não existe `POST`.** Um bilhete só nasce de uma encomenda paga, através do evento `order.confirmed`.

Os estados são `valid → used` ou `valid → cancelled`. O código tem 130 bits aleatórios, por isso ninguém consegue adivinhar o de outra pessoa.

**Dados:** `tickets`, `outbox`, `processed_messages`, `cancelled_orders`.

### 4.6 Notifications

**Responsabilidade:** avisar o utilizador e guardar o histórico. O envio é simulado: a notificação fica registada, não é enviado nenhum email.

| Método e caminho | Quem | O que faz |
| --- | --- | --- |
| `GET /api/notifications`, `GET /api/notifications/{id}` | dono, admin | Histórico e detalhe |
| `POST /api/notifications` | admin | Enviar uma manualmente |
| `PATCH /api/notifications/{id}` | dono | Marcar como lida |
| `DELETE /api/notifications/{id}` | dono, admin | Eliminar |

**Dados:** coleção `notifications`. Um índice único por mensagem e utilizador impede avisos repetidos.

### 4.7 Frontend

Aplicação estática (HTML, CSS e JavaScript, sem framework) servida por nginx em `/`. Não tem regras de negócio: apenas chama a API pelo gateway. O painel **Requests** mostra cada chamada com o respetivo `correlationId`, o que é útil na demonstração.

## 5. Fluxos principais

### 5.1 Comprar um bilhete

```mermaid
sequenceDiagram
    actor C as Cliente
    participant O as Orders
    participant E as Events
    participant P as Payments
    participant MQ as RabbitMQ
    participant T as Tickets
    participant N as Notifications

    C->>O: POST /api/orders
    O->>O: agenda a devolução dos lugares (segurança)
    O->>E: POST /internal/reservations
    E->>E: retira os lugares com um UPDATE atómico
    E-->>O: preços e prazo de cancelamento
    O->>O: guarda a encomenda e order.created
    O-->>C: 201, pending (10 min)
    O-)MQ: order.created
    MQ-)N: "Reservation held"

    C->>P: POST /api/payments
    P->>O: GET /api/orders/{id}
    O-->>P: total e estado
    P->>P: guarda o pagamento e payment.succeeded
    P-->>C: 201, succeeded
    P-)MQ: payment.succeeded
    MQ-)O: confirma a encomenda
    O-)MQ: order.confirmed
    MQ-)T: emite um bilhete por lugar
    T-)MQ: tickets.issued
    MQ-)N: avisa que os bilhetes estão prontos
```

O cliente recebe a resposta do pagamento **antes** de os bilhetes existirem. A confirmação e a emissão acontecem a seguir, normalmente em cerca de um segundo. É a chamada *consistência eventual*: por isso o frontend espera e volta a perguntar.

| Se... | Então... |
| --- | --- |
| não há lugares | 409 `SOLD_OUT`; nada fica reservado |
| o cartão é recusado | `payment.failed` cancela a encomenda e os lugares voltam à venda |
| o cliente não paga em 10 minutos | a encomenda expira e os lugares voltam à venda |
| o pagamento chega depois de expirar | o Orders publica `order.cancelled` e o Payments reembolsa |

### 5.2 Cancelar uma encomenda

```mermaid
sequenceDiagram
    actor C as Cliente
    participant O as Orders
    participant E as Events
    participant MQ as RabbitMQ
    participant P as Payments
    participant T as Tickets
    participant N as Notifications
    C->>O: DELETE /api/orders/{id}
    alt paga e fora do prazo
        O-->>C: 409 CANCELLATION_CLOSED
    else dentro do prazo ou ainda por pagar
        O->>O: cancelled + order.cancelled + devolução agendada
        O-->>C: 204
        O->>E: DELETE /internal/reservations/{id}
        O-)MQ: order.cancelled
        par
            MQ-)P: reembolsa, se estava paga
        and
            MQ-)T: cancela os bilhetes ainda válidos
        and
            MQ-)N: avisa o cliente
        end
    end
```

O organizador define o prazo no campo `cancelUntil` do evento; sem ele, é a hora de início. O prazo é **copiado para a encomenda no momento da compra**, por isso uma alteração posterior não retira o direito a quem já comprou.

### 5.3 Cancelar um evento

O Events publica `event.updated` com `status: cancelled`. O Notifications avisa quem tem lugares. O Orders cancela todas as encomendas do evento, sem olhar ao prazo, e o `order.cancelled` de cada uma desencadeia o reembolso, tal como em 5.2.

### 5.4 Validar à entrada

```sql
UPDATE tickets SET status = 'used', used_at = now()
WHERE code = $1 AND status = 'valid'
```

Se dois validadores lerem o mesmo QR no mesmo instante, a base de dados só deixa um deles alterar a linha. O outro recebe 409 `TICKET_ALREADY_USED`.

## 6. Comunicação entre serviços

### Síncrona (REST)

| De → para | Para quê | Se o destino falhar |
| --- | --- | --- |
| Orders → Events | Reter lugares e obter preços | 503 `EVENTS_UNAVAILABLE`; ler e cancelar encomendas continua a funcionar |
| Payments → Orders | Saber o valor e o estado da encomenda | 503 `ORDERS_UNAVAILABLE`; nada é cobrado |

São síncronas porque o cliente precisa da resposta naquele momento: não faz sentido aceitar uma reserva sem saber se há lugares. Ambas têm um limite de 5 segundos.

### Assíncrona (RabbitMQ)

Existe um *exchange* do tipo *topic*, `ticketflow.events`, e a chave de encaminhamento é o nome do evento. Cada consumidor tem a sua própria fila, por isso o mesmo evento chega a vários serviços.

| Evento | Publica | Consome | Efeito |
| --- | --- | --- | --- |
| `order.created` | Orders | Notifications | Avisa que a reserva está feita |
| `payment.succeeded` | Payments | Orders, Notifications | Confirma a encomenda |
| `payment.failed` | Payments | Orders, Notifications | Cancela a encomenda e devolve os lugares |
| `order.confirmed` | Orders | Tickets | Emite os bilhetes |
| `order.cancelled` | Orders | Payments, Tickets, Notifications | Reembolsa e cancela bilhetes |
| `tickets.issued` | Tickets | Notifications | Avisa que os bilhetes estão prontos |
| `event.updated` | Events | Notifications, Orders | Avisa; se foi cancelado, cancela as encomendas |

```json
{
  "id": "uuid da mensagem",
  "type": "order.confirmed",
  "occurredAt": "2026-12-30T18:30:00Z",
  "correlationId": "id do pedido HTTP que deu origem",
  "data": { "orderId": "...", "userId": "...", "items": [] }
}
```

Quando o processamento falha, o consumidor volta a tentar durante cerca de 40 segundos. Se continuar a falhar, a mensagem regressa à fila mais uma vez e, por fim, vai para a fila de mensagens mortas (`<fila>.dlq`), onde pode ser analisada. Mensagens inválidas vão logo para lá.

### Porquê não usar só REST

Se o Orders chamasse diretamente o Tickets e o Notifications, uma compra só funcionaria com todos ativos. Com filas, a compra termina e as mensagens esperam por quem estiver em baixo. O preço a pagar é a consistência eventual e a necessidade de lidar com mensagens repetidas.

## 7. Consistência e concorrência

Não existe uma transação que abranja vários serviços. Estes padrões substituem-na:

| Padrão | Problema que resolve | Onde |
| --- | --- | --- |
| **Saga por coreografia** | Uma compra passa por 4 serviços e pode falhar a meio. Cada passo reage a um evento, e as falhas têm ação de compensação (devolver lugares, reembolsar) | Orders, Payments, Tickets, Events |
| **Transactional outbox** | Guardar na BD e publicar no RabbitMQ não é atómico: uma falha entre os dois perderia o evento. Guarda-se o evento na mesma transação e publica-se depois | Orders, Tickets, Events (tabela); Payments (dentro do documento) |
| **Consumidor idempotente** | O RabbitMQ pode entregar a mesma mensagem duas vezes. O `id` já tratado é ignorado | `processed_messages` em Orders e Tickets; índice único em Notifications; em Payments, só se reembolsa um pagamento ainda não reembolsado |
| **UPDATE atómico condicional** | Duas compras simultâneas do último lugar | `ticket_types.available_seats`, `tickets.status` |
| **Devolução agendada** | O Orders falha depois de reter lugares e antes de guardar a encomenda | `seat_releases`, escrita **antes** de chamar o Events |
| **Registo de cancelamento** | O cancelamento chega antes daquilo que deve cancelar | `cancelled_orders`, `cancelled_events`, reservas `released` |

### Como se evita vender lugares a mais

```sql
UPDATE ticket_types SET available_seats = available_seats - $3
WHERE id = $1 AND event_id = $2 AND available_seats >= $3
```

A verificação e a subtração são uma só operação. A abordagem intuitiva, ler primeiro e subtrair depois, falha quando dois pedidos leem o mesmo valor. Como última defesa, uma restrição `CHECK` impede valores negativos. Um teste lança 40 reservas simultâneas para confirmar que não se vende acima da lotação.

As *goroutines* do Go dão capacidade de resposta, mas não resolvem este problema: com várias réplicas, só a base de dados vê todos os pedidos.

### Várias réplicas a fazer a mesma tarefa

As tarefas em segundo plano correm em todas as réplicas. `FOR UPDATE SKIP LOCKED` faz com que cada uma pegue em linhas diferentes, sem eleger uma réplica principal.

## 8. Segurança

- **Autenticação:** JWT assinado com HS256, válido 1 hora. Só o Users conhece a lógica dos tokens; os outros recebem a identidade já verificada.
- **Autorização:** cada serviço verifica o papel e o dono. Pedir um recurso de outra pessoa devolve 404 em vez de 403, para não revelar que existe.
- **Valores:** preços, totais e estados nunca vêm do cliente. O dinheiro é sempre um inteiro em cêntimos.
- **Palavras-passe e cartões:** bcrypt para as primeiras; dos segundos só ficam os últimos 4 dígitos.
- **API interna:** `/internal/reservations` não tem rota no gateway.
- **Frontend:** o texto escrito por utilizadores nunca é inserido como HTML.

## 9. Infraestrutura e alta disponibilidade

### Dois ambientes

| | Docker Compose | Docker Swarm |
| --- | --- | --- |
| Para quê | Desenvolvimento | Demonstração e produção |
| Serviços | 1 réplica | 2 réplicas ou mais |
| Bases de dados | 6 contentores independentes | Clusters replicados |
| Portas dos serviços | Abertas, para depuração | Fechadas: só o gateway |

### Swarm

```mermaid
flowchart TB
    C[Cliente] --> GW[Traefik × 2]
    GW --> S[6 serviços, frontend e docs<br/>× 2 cada]
    S --> H[HAProxy × 2]
    H -->|só o primário| PG1[(postgres-1)]
    H -.-> PG2[(postgres-2)]
    PG1 <-->|replicação síncrona| PG2
    PG1 & PG2 --- ET[etcd × 3<br/>decide quem é o primário]
    H --> R[(RabbitMQ × 3<br/>quorum queues)]
    S --> MG[(MongoDB × 3<br/>replica set)]
```

| Componente | Função |
| --- | --- |
| **Traefik** | Descobre as réplicas pelas *labels* do Swarm. Se uma morrer, repete o pedido noutra |
| **Patroni** | Gere o PostgreSQL: promove a réplica quando o primário morre |
| **etcd** | Guarda a decisão de quem é o primário. São 3 para haver sempre maioria |
| **HAProxy** | Dá um endereço fixo: leva sempre ao PostgreSQL primário e a um RabbitMQ ativo |

**Database per Service num cluster partilhado.** Os quatro serviços PostgreSQL usam o mesmo cluster, mas cada um tem a sua base de dados e o seu utilizador, que não consegue ligar-se às dos outros. Um cluster por serviço exigiria mais de 25 contentores só para bases de dados.

### Análise de pontos únicos de falha

Cada nó foi morto com compras a decorrer, num Swarm de uma só máquina:

| Nó morto | Pedidos falhados | Encomendas pagas perdidas |
| --- | --- | --- |
| PostgreSQL primário | erros durante cerca de 17 s, até à promoção | 0 de 251 |
| MongoDB primário | nenhum (pagamentos até 5 s mais lentos) | 0 de 222 |
| RabbitMQ (líder da fila `orders`) | nenhum | 0 de 264 |
| HAProxy | 2, os que estavam em curso | 0 de 216 |
| etcd | nenhum | 0 de 220 |

**O que continua a ser um ponto único de falha:** a própria máquina, quando o Swarm só tem uma. O [README](../README.md#high-availability) explica como distribuir os clusters por três.

### Escalar

```bash
docker service scale ticketflow_orders=5
```

Não é preciso mudar configuração. O Traefik descobre as novas réplicas e as tarefas em segundo plano repartem o trabalho entre si.

## 10. Logging

Todos os serviços escrevem JSON para o *stdout* (Pino em Node, zerolog em Go), com `timestamp`, `level`, `service`, `correlationId` e `message`.

O `correlationId` é o que liga tudo: vem do cabeçalho `X-Correlation-Id`, ou é criado se faltar, e acompanha as chamadas REST e as mensagens do RabbitMQ. Com ele segue-se uma compra pelos vários serviços:

```bash
docker compose logs | grep <correlationId>
```

As palavras-passe e os tokens nunca são registados.

## 11. Documentação da API e testes

- **Swagger:** uma página única em `/api/docs`, com todos os serviços.
- **Postman:** a coleção em `postman/` percorre a aplicação inteira e verifica cada resposta. Cria os seus próprios dados, por isso pode ser repetida.
- **Testes automáticos:** Jest e Supertest em Node, `testing` com `-race` em Go. Correm no GitHub Actions em cada *pull request*.

| Verificação (30/12/2026) | Resultado |
| --- | --- |
| Testes dos seis serviços | todos passam |
| Postman no Compose | 203 de 203 |
| Postman no Swarm | 197 de 197 (sem a pasta das portas diretas) |

## 12. Limitações conhecidas

- **Pagamentos, reembolsos e emails são simulados.** Um fornecedor real exigiria uma chave de idempotência na cobrança.
- **Sem HTTPS.** Em produção, o Traefik teria de terminar o TLS.
- **Credenciais de demonstração** no `docker-stack.yml`. Em produção, usar *Docker secrets*.
- **Sem *refresh token*:** ao fim de 1 hora é preciso voltar a fazer login.
- **Os recintos são geridos por administradores.** O relatório da 1.ª entrega (RF05) atribui essa tarefa ao organizador.
- **Qualquer organizador** consegue ver as vendas e validar bilhetes de qualquer evento, e não só dos seus.
- **No Compose, as portas diretas dos serviços não passam pelo gateway.** Quem estiver na mesma rede pode falsificar os cabeçalhos de identidade. No Swarm isto não acontece.
- **O Users está no caminho de todos os pedidos protegidos.** Se todas as réplicas falharem, só fica disponível o que não precisa de verificação.
