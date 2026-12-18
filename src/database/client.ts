import { MongoClient } from "mongodb";
import { readDatabaseEnv } from "../config/env.js";
import { ApiError } from "../shared/errors/ApiError.js";
import { collections } from "./collections.js";

async function connect() {
  const { uri, name } = readDatabaseEnv(process.env);
  const client = new MongoClient(uri, {
    maxPoolSize: 5,
    minPoolSize: 0,
    maxIdleTimeMS: 60_000,
    serverSelectionTimeoutMS: 8_000,
    waitQueueTimeoutMS: 5_000,
  });

  try {
    await client.connect();
    const db = client.db(name);
    await db.command({ ping: 1 });
    return { client, db, collections: collections(db) };
  } catch (error) {
    await client.close();
    throw error;
  }
}

// Concurrent requests in the same warm process share even the first connection.
let pending: ReturnType<typeof connect> | undefined;

export function getDatabase() {
  pending ??= connect().catch(() => {
    pending = undefined;
    throw new ApiError(503, "DATABASE_UNAVAILABLE", "Database unavailable.");
  });
  return pending;
}

// Only for terminating scripts and tests. Never close the pool per request.
export async function closeDatabase() {
  const connection = await pending;
  pending = undefined;
  await connection?.client.close();
}
