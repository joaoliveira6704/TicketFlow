# Dificuldades e como foram resolvidas

Problemas do desenvolvimento do TicketFlow, a causa de cada um, a solução e o que se aprendeu. A maioria foi encontrada na prática; alguns (1.3 a 1.5, 2.2, 2.3 e 4.2) foram previstos e evitados no desenho. O funcionamento da aplicação está em [arquitetura.md](arquitetura.md).

> **Nota para a equipa.** Esta lista vem do código, do histórico do Git, do [registo de decisões](../.agents/decisions.md) e dos testes feitos em 29 e 30 de dezembro. Não inclui dificuldades que não deixam rasto no repositório: organização do grupo, gestão do tempo ou aprendizagem de Go. Essas têm de ser acrescentadas por quem as viveu (ver [o fim do documento](#7-a-completar-pela-equipa)).

## As cinco mais importantes

| Dificuldade | Solução |
| --- | --- |
| Não vender o mesmo lugar duas vezes | `UPDATE` atómico na base de dados, em vez de verificar primeiro e gravar depois |
| Não perder eventos entre a base de dados e o RabbitMQ | *Transactional outbox* |
| Mensagens repetidas ou fora de ordem | Consumidores idempotentes e registo dos cancelamentos |
| Bases de dados e RabbitMQ como pontos únicos de falha | Patroni, *replica set* e cluster com *quorum queues* |
| Pedidos presos quando um nó morre | Limites de tempo, *keepalive* e repetição no gateway |

## 1. Dados distribuídos e concorrência

### 1.1 Vender lugares a mais

- **Problema:** com várias réplicas do Orders, dois pedidos podem ler "resta 1 lugar" ao mesmo tempo e ambos vender.
- **Solução:** verificar e subtrair numa só instrução, `UPDATE ... WHERE available_seats >= n`, com uma restrição `CHECK` como última defesa. Um teste com 40 reservas simultâneas confirma-o.
- **Aprendizagem:** as *goroutines* dão capacidade de resposta, não correção. A garantia tem de estar onde todas as réplicas se encontram: na base de dados.

### 1.2 Encomendas a zero euros

- **Problema:** o Orders aceitava tipos de bilhete que não existiam, com valor de 0 €, porque o Events ainda não geria tipos, preços e lugares.
- **Solução:** o Events passou a ser o dono dos preços e dos lugares. O Orders pede-lhe a reserva e usa o preço que recebe.
- **Aprendizagem:** definir cedo que serviço é dono de cada dado, e nunca aceitar um preço do cliente.

### 1.3 Guardar e publicar não é atómico

- **Problema:** se o serviço falhasse entre guardar o pagamento e publicar `payment.succeeded`, o cliente pagava e a encomenda nunca era confirmada.
- **Solução:** *transactional outbox*. O evento é guardado na mesma transação que os dados e publicado depois, até o RabbitMQ confirmar a receção.
- **Consequência:** a mesma mensagem pode ser publicada duas vezes, o que leva ao ponto seguinte.

### 1.4 Mensagens repetidas e fora de ordem

- **Problema:** uma mensagem repetida emitiria bilhetes a dobrar. E o `order.cancelled` pode ser tratado antes do `order.confirmed` da mesma encomenda, deixando bilhetes válidos numa encomenda cancelada.
- **Solução:** cada consumidor regista os identificadores já tratados. O Tickets guarda também as encomendas canceladas e trata uma mensagem de cada vez por encomenda, com um *advisory lock*.

### 1.5 Lugares presos

- **Problema:** se o Orders falhasse depois de reter lugares no Events e antes de guardar a encomenda, esses lugares ficavam ocupados para sempre.
- **Solução:** agendar a devolução **antes** de pedir a reserva (tabela `seat_releases`) e anulá-la quando a encomenda é guardada. Se o Events estiver em baixo, a devolução espera e é repetida.

### 1.6 O reembolso que era prometido e não acontecia

- **Problema:** ao cancelar um evento, a notificação dizia que a encomenda seria reembolsada, mas nenhum serviço o fazia.
- **Solução:** o Orders passou a consumir `event.updated` e a cancelar as encomendas do evento, o que desencadeia o reembolso. Um *lock* por evento e a tabela `cancelled_events` cobrem a compra feita no instante do cancelamento.
- **Aprendizagem:** com coreografia, ninguém vê o fluxo completo. Vale a pena seguir cada evento até ao fim e confirmar que alguém reage.

## 2. Autenticação e gateway

### 2.1 Serviços fora da verificação do JWT

- **Problema:** o Payments e o Notifications rejeitavam utilizadores autenticados e aceitavam um `X-User-Id` falsificado. No Tickets, qualquer pessoa sem login podia ler e validar bilhetes.
- **Solução:** todas as rotas protegidas passaram pelo `forwardAuth`, e o Tickets passou a verificar o dono e o papel. A pasta "Gateway security" do Postman testa a falsificação.
- **Aprendizagem:** confiar em cabeçalhos só é seguro se o gateway os substituir sempre. Um serviço esquecido fica completamente aberto.

### 2.2 Visitantes sem login

- **Problema:** exigir token em tudo impedia ver eventos sem conta. Deixar as rotas fora da verificação permitia falsificar a identidade.
- **Solução:** sem token, o pedido segue como anónimo e sem identidade; com um token inválido, a resposta é 401.

### 2.3 Alterações de papel que demoravam a ter efeito

- **Problema:** com o papel dentro do token, um utilizador desativado continuava com acesso até 1 hora.
- **Solução:** ler o utilizador na base de dados em cada verificação. É um compromisso assumido: mais carga no Users, em troca de efeito imediato.

## 3. Docker Swarm

### 3.1 O Swarm ignora o `depends_on`

- **Problema:** no Compose os serviços esperam pela base de dados; no Swarm arrancam todos ao mesmo tempo e falham.
- **Solução:** cada serviço volta a tentar e o Swarm reinicia-o até haver base de dados. As migrações e os dados de demonstração são tarefas únicas com várias tentativas.

### 3.2 Pedidos presos depois de uma réplica morrer

- **Problema:** até o Traefik perceber que a réplica já não existia, continuava a enviar-lhe pedidos, que ficavam pendurados.
- **Solução:** limite de 1 segundo para estabelecer ligação e repetição noutra réplica. Resultado: 0 de 360 pedidos falhados ao matar uma réplica do Events, e o mesmo com o Users.

### 3.3 Configurações que não se atualizam

- **Problema:** o Swarm não deixa alterar um `config` em uso (`only updates to Labels are allowed`).
- **Solução:** remover a stack e voltar a fazer o deploy. Os volumes mantêm os dados, o que foi confirmado. Está documentado no README.

### 3.4 Imagens com o nome errado em macOS

- **Problema:** o comando do README `docker build -t ticketflow/$s:latest` criava `ticketflow/usersatest`. No zsh, o terminal do macOS, `$s:l` significa "converter para minúsculas". O Swarm continuava a usar imagens antigas sem dar qualquer erro.
- **Como se descobriu:** a coleção Postman passava no Compose e falhava no Swarm, só nas rotas novas.
- **Solução:** escrever `${s}:latest`.

## 4. Alta disponibilidade das bases de dados

Foi a parte mais difícil: replicar serviços sem estado é mudar um número; replicar bases de dados obriga a decidir quem manda.

### 4.1 Quantos clusters

- **Problema:** seis bases de dados replicadas, cada uma com o seu cluster, seriam mais de 25 contentores.
- **Solução:** um cluster PostgreSQL e um MongoDB, com uma base de dados por serviço. No PostgreSQL, cada serviço tem também o seu utilizador, sem acesso às dos outros.
- **Compromisso:** o isolamento é lógico, não físico. Um problema no cluster PostgreSQL afeta quatro serviços.

### 4.2 Eleger um primário sem haver dois

- **Problema:** com dois nós que deixam de se ver, ambos podiam julgar-se o primário.
- **Solução:** Patroni com 3 nós de etcd, que decidem por maioria. A replicação é síncrona, para uma promoção não perder encomendas já confirmadas.

### 4.3 Uma réplica que demorava minutos a existir

- **Problema:** no primeiro deploy, a réplica continuava em `creating replica` minutos depois. Durante esse tempo não havia redundância, mas tudo parecia funcionar.
- **Causa:** a cópia inicial esperava pelo *checkpoint* normal do PostgreSQL.
- **Solução:** `checkpoint: fast`. O cluster passou a ficar completo em 13 segundos.

### 4.4 Pedidos presos 30 segundos na mudança de primário

- **Problema:** a promoção funcionava, mas os pedidos em curso ficavam presos 30 segundos.
- **Causa:** ligações abertas para um nó que desapareceu sem as fechar, e *pools* sem limite de tempo de ligação. Por omissão, o Linux insiste cerca de 15 minutos.
- **Solução:** *keepalive*, limites de tempo no HAProxy, nos serviços e no TCP dos contentores. O serviço volta ao normal em cerca de 17 segundos.
- **Limite:** a espera mínima do Patroni antes de promover (`ttl`) é de 20 segundos. Reduzi-la aumentaria o risco de trocas desnecessárias.

### 4.5 Mensagens perdidas durante a troca

- **Problema:** os consumidores só repetiam uma mensagem falhada uma vez. Numa troca de primário, que demora cerca de 20 segundos, iriam todas para a fila de mensagens mortas.
- **Solução:** repetir com intervalos crescentes durante cerca de 40 segundos. Além disso, o Payments e o Notifications deixaram de terminar quando perdem o RabbitMQ e passaram a ligar-se de novo.
- **Resultado:** com compras a decorrer, nenhuma encomenda paga se perdeu em nenhum dos cinco cenários de falha ([tabela](arquitetura.md#análise-de-pontos-únicos-de-falha)).

## 5. Ferramentas e trabalho em equipa

| Problema | Causa | Solução |
| --- | --- | --- |
| Coleção Postman impossível de importar | JSON inválido depois de um *merge* | Coleção refeita, com testes em todos os pedidos |
| GraphQL prometido no relatório, mas em falta | O serviço Events ainda não o tinha | Apollo Server 6, só de leitura |
| CI incompatível com o Apollo Server 6 | Exige Node.js 22.18 ou superior e o CI usava o 20 | CI atualizado para o Node.js 22 |
| `git push` recusado | O token do GitHub não tinha a permissão `workflow`, necessária para alterar `.github/workflows` | Corrigir as permissões do token |
| Portas em conflito no Compose | Quatro PostgreSQL e dois MongoDB na mesma máquina | Uma porta diferente para cada um |

## 6. O que faríamos de outra forma

Propostas que resultam dos problemas acima, para a equipa confirmar:

1. **Testar falhas desde o início.** Quase todos os problemas da secção 4 eram invisíveis até se matar um nó com tráfego a decorrer.
2. **Pôr o Swarm a funcionar mais cedo**, e não só o Compose. Os dois comportam-se de forma diferente no arranque, na rede e nas configurações.
3. **Fechar os contratos entre serviços antes de os programar:** quem é dono de cada dado, e que campos leva cada evento.
4. **Correr a coleção Postman no CI**, para detetar cedo um JSON inválido ou uma rota em falta.

**Comparação com um monólito.** Num monólito, a compra seria uma única transação. Os problemas 1.3 a 1.6 não existiriam, tal como a maior parte da secção 2. Em troca, não seria possível escalar só as vendas, usar Go apenas onde compensa, nem continuar a vender com as notificações em baixo. Para uma aplicação pequena e com uma equipa de três pessoas, o monólito seria mais simples; os microserviços justificam-se pelos picos de procura e pelo isolamento de falhas.

## 7. A completar pela equipa

- [ ] Dificuldades de organização, divisão do trabalho e prazos
- [ ] Curva de aprendizagem (Go, RabbitMQ, Swarm, GraphQL)
- [ ] Como e porquê foram usadas ferramentas de IA, pedido no enunciado (alínea 20)
- [ ] Confirmar as secções 5 e 6
