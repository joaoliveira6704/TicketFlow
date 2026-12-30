#!/bin/sh
# Turns the three MongoDB nodes into one replica set. Safe to run again.
set -eu

mongosh --quiet --host mongo-1 --eval '
  try {
    print("already set up: " + rs.status().set);
  } catch (err) {
    if (err.codeName !== "NotYetInitialized") throw err;
    rs.initiate({
      _id: "ticketflow",
      // A new primary is elected about 5 s after the old one dies
      settings: { electionTimeoutMillis: 5000 },
      members: [
        { _id: 0, host: "mongo-1:27017" },
        { _id: 1, host: "mongo-2:27017" },
        { _id: 2, host: "mongo-3:27017" },
      ],
    });
    print("replica set created");
  }'
