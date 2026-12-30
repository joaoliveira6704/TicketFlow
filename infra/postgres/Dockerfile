# PostgreSQL managed by Patroni: elects a primary, replicates to the other nodes
# and promotes a replica when the primary dies. Used by docker-stack.yml only.
FROM postgres:17

RUN apt-get update \
  && apt-get install -y --no-install-recommends patroni python3-etcd python3-psycopg2 curl \
  && rm -rf /var/lib/apt/lists/*

COPY patroni.yml /etc/patroni.yml
COPY --chmod=755 create-databases.sh /usr/local/bin/create-databases.sh

USER postgres
EXPOSE 5432 8008
ENTRYPOINT []
CMD ["patroni", "/etc/patroni.yml"]
